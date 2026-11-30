//! A time-varying, divergence-free flow field baked onto a coarse grid.
//!
//! Evaluating curl noise per particle would cost several noise lookups for
//! each of thousands of particles every step. Instead the field is baked onto
//! a grid (one node every `cell` pixels) a few dozen times per second, and
//! particles sample it with bilinear interpolation, which is a handful of
//! multiply-adds.

use crate::noise::Noise;

/// World pixels per unit of noise space. Larger means broader currents.
const NOISE_SCALE: f32 = 1.0 / 360.0;

pub struct FlowField {
    cell: f32,
    cols: usize,
    rows: usize,
    vx: Vec<f32>,
    vy: Vec<f32>,
}

impl FlowField {
    pub fn new(width: f32, height: f32, cell: f32) -> Self {
        let mut f = Self {
            cell,
            cols: 0,
            rows: 0,
            vx: Vec::new(),
            vy: Vec::new(),
        };
        f.resize(width, height);
        f
    }

    pub fn resize(&mut self, width: f32, height: f32) {
        self.cols = (width / self.cell).ceil() as usize + 2;
        self.rows = (height / self.cell).ceil() as usize + 2;
        let n = self.cols * self.rows;
        self.vx.clear();
        self.vx.resize(n, 0.0);
        self.vy.clear();
        self.vy.resize(n, 0.0);
    }

    pub fn cols(&self) -> usize {
        self.cols
    }

    pub fn rows(&self) -> usize {
        self.rows
    }

    /// Stream function: two drifting noise layers. Its curl is the velocity.
    #[inline]
    fn psi(noise: &Noise, x: f32, y: f32, t: f32) -> f32 {
        let sx = x * NOISE_SCALE;
        let sy = y * NOISE_SCALE;
        noise.fbm(sx + t * 0.045, sy - t * 0.035, 2)
            + 0.35 * noise.noise2(sx * 2.7 - t * 0.11, sy * 2.7 + t * 0.07)
    }

    /// Recomputes every grid node for time `t`. Velocities are normalised so
    /// that a typical current has a magnitude near 1; callers scale it.
    pub fn bake(&mut self, noise: &Noise, t: f32) {
        let e = self.cell * 0.5;
        // d(psi)/dx is ~NOISE_SCALE per pixel; undo that so output is ~unit.
        let k = 1.0 / (2.0 * e * NOISE_SCALE) * 0.9;
        for r in 0..self.rows {
            let y = r as f32 * self.cell;
            for c in 0..self.cols {
                let x = c as f32 * self.cell;
                let dpdx = Self::psi(noise, x + e, y, t) - Self::psi(noise, x - e, y, t);
                let dpdy = Self::psi(noise, x, y + e, t) - Self::psi(noise, x, y - e, t);
                let i = r * self.cols + c;
                // curl(psi) = (d psi / dy, -d psi / dx)
                self.vx[i] = dpdy * k;
                self.vy[i] = -dpdx * k;
            }
        }
    }

    /// Bilinearly interpolated velocity at a world position.
    #[inline]
    pub fn sample(&self, x: f32, y: f32) -> (f32, f32) {
        let gx = (x / self.cell).clamp(0.0, (self.cols - 1) as f32 - 0.001);
        let gy = (y / self.cell).clamp(0.0, (self.rows - 1) as f32 - 0.001);
        let c = gx as usize;
        let r = gy as usize;
        let tx = gx - c as f32;
        let ty = gy - r as f32;
        let i00 = r * self.cols + c;
        let i10 = i00 + 1;
        let i01 = i00 + self.cols;
        let i11 = i01 + 1;
        let top_x = self.vx[i00] + (self.vx[i10] - self.vx[i00]) * tx;
        let bot_x = self.vx[i01] + (self.vx[i11] - self.vx[i01]) * tx;
        let top_y = self.vy[i00] + (self.vy[i10] - self.vy[i00]) * tx;
        let bot_y = self.vy[i01] + (self.vy[i11] - self.vy[i01]) * tx;
        (top_x + (bot_x - top_x) * ty, top_y + (bot_y - top_y) * ty)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::rng::Rng;

    fn baked(t: f32) -> FlowField {
        let noise = Noise::new(&mut Rng::new(21));
        let mut f = FlowField::new(800.0, 600.0, 25.0);
        f.bake(&noise, t);
        f
    }

    #[test]
    fn grid_covers_the_world() {
        let f = FlowField::new(800.0, 600.0, 25.0);
        assert!((f.cols() - 1) as f32 * 25.0 >= 800.0);
        assert!((f.rows() - 1) as f32 * 25.0 >= 600.0);
    }

    #[test]
    fn samples_are_finite_everywhere_including_out_of_bounds() {
        let f = baked(1.5);
        for &(x, y) in &[
            (-50.0, -50.0),
            (0.0, 0.0),
            (400.0, 300.0),
            (799.9, 599.9),
            (5000.0, 5000.0),
        ] {
            let (vx, vy) = f.sample(x, y);
            assert!(vx.is_finite() && vy.is_finite());
        }
    }

    #[test]
    fn has_meaningful_magnitude() {
        let f = baked(0.0);
        let mut total = 0.0;
        let mut n = 0.0;
        for i in 0..40 {
            for j in 0..30 {
                let (vx, vy) = f.sample(i as f32 * 20.0, j as f32 * 20.0);
                total += (vx * vx + vy * vy).sqrt();
                n += 1.0;
            }
        }
        let mean = total / n;
        assert!(mean > 0.1 && mean < 5.0, "mean speed {mean}");
    }

    #[test]
    fn is_nearly_divergence_free() {
        // Curl fields have zero divergence; the discrete version should be small
        // relative to the field's own gradients.
        let f = baked(2.0);
        let h = 2.0;
        let mut div_sum = 0.0;
        let mut grad_sum = 0.0;
        for i in 2..38 {
            for j in 2..28 {
                let (x, y) = (i as f32 * 20.0, j as f32 * 20.0);
                let dvx = (f.sample(x + h, y).0 - f.sample(x - h, y).0) / (2.0 * h);
                let dvy = (f.sample(x, y + h).1 - f.sample(x, y - h).1) / (2.0 * h);
                let dvx_dy = (f.sample(x, y + h).0 - f.sample(x, y - h).0) / (2.0 * h);
                div_sum += (dvx + dvy).abs();
                grad_sum += dvx.abs() + dvy.abs() + dvx_dy.abs();
            }
        }
        assert!(
            div_sum < grad_sum * 0.35,
            "div {div_sum} vs grad {grad_sum}"
        );
    }

    #[test]
    fn evolves_over_time() {
        let a = baked(0.0);
        let b = baked(10.0);
        assert_ne!(a.sample(300.0, 200.0), b.sample(300.0, 200.0));
    }
}
