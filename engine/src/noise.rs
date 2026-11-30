//! Seeded 2D gradient noise (Perlin-style) and fractal Brownian motion.
//!
//! The flow field that moves every particle is the curl of this noise, which
//! gives smooth, divergence-free motion: particles swirl and braid instead of
//! clumping into sinks.

use crate::rng::Rng;

pub struct Noise {
    perm: [u8; 512],
}

#[inline]
fn fade(t: f32) -> f32 {
    t * t * t * (t * (t * 6.0 - 15.0) + 10.0)
}

#[inline]
fn lerp(a: f32, b: f32, t: f32) -> f32 {
    a + (b - a) * t
}

#[inline]
fn grad(hash: u8, x: f32, y: f32) -> f32 {
    match hash & 7 {
        0 => x + y,
        1 => -x + y,
        2 => x - y,
        3 => -x - y,
        4 => x,
        5 => -x,
        6 => y,
        _ => -y,
    }
}

impl Noise {
    /// Builds a permutation table shuffled by `rng` (Fisher-Yates).
    pub fn new(rng: &mut Rng) -> Self {
        let mut p: [u8; 256] = core::array::from_fn(|i| i as u8);
        for i in (1..256usize).rev() {
            let j = rng.below(i as u32 + 1) as usize;
            p.swap(i, j);
        }
        let perm = core::array::from_fn(|i| p[i & 255]);
        Self { perm }
    }

    /// Gradient noise in roughly `[-1, 1]`.
    pub fn noise2(&self, x: f32, y: f32) -> f32 {
        let xf = x.floor();
        let yf = y.floor();
        let xi = (xf as i32 & 255) as usize;
        let yi = (yf as i32 & 255) as usize;
        let x = x - xf;
        let y = y - yf;
        let u = fade(x);
        let v = fade(y);
        let p = &self.perm;
        let a = p[xi] as usize + yi;
        let b = p[xi + 1] as usize + yi;
        let n00 = grad(p[a], x, y);
        let n10 = grad(p[b], x - 1.0, y);
        let n01 = grad(p[a + 1], x, y - 1.0);
        let n11 = grad(p[b + 1], x - 1.0, y - 1.0);
        lerp(lerp(n00, n10, u), lerp(n01, n11, u), v) * 0.75
    }

    /// Fractal Brownian motion: `octaves` layers of noise, each at double the
    /// frequency and half the amplitude of the last. Normalised to roughly
    /// `[-1, 1]`.
    pub fn fbm(&self, x: f32, y: f32, octaves: u32) -> f32 {
        let mut sum = 0.0;
        let mut amp = 1.0;
        let mut norm = 0.0;
        let (mut x, mut y) = (x, y);
        for _ in 0..octaves {
            sum += amp * self.noise2(x, y);
            norm += amp;
            amp *= 0.5;
            // Rotate between octaves to hide grid alignment.
            let nx = x * 1.6 + y * 1.2;
            let ny = -x * 1.2 + y * 1.6;
            x = nx + 17.31;
            y = ny - 9.17;
        }
        sum / norm
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn make(seed: u64) -> Noise {
        Noise::new(&mut Rng::new(seed))
    }

    #[test]
    fn deterministic_for_a_seed() {
        let a = make(3);
        let b = make(3);
        for i in 0..200 {
            let (x, y) = (i as f32 * 0.37, i as f32 * -0.91);
            assert_eq!(a.noise2(x, y), b.noise2(x, y));
        }
    }

    #[test]
    fn bounded_and_finite() {
        let n = make(11);
        for i in 0..5_000 {
            let x = (i as f32 * 0.173) - 400.0;
            let y = (i as f32 * 0.311) - 250.0;
            let v = n.noise2(x, y);
            let f = n.fbm(x, y, 4);
            assert!(v.is_finite() && v.abs() <= 1.0, "noise2 {v}");
            assert!(f.is_finite() && f.abs() <= 1.0, "fbm {f}");
        }
    }

    #[test]
    fn zero_at_lattice_points() {
        let n = make(5);
        for i in -5..5 {
            assert_eq!(n.noise2(i as f32, (i * 3) as f32), 0.0);
        }
    }

    #[test]
    fn is_continuous() {
        let n = make(8);
        let mut prev = n.noise2(0.0, 0.5);
        for i in 1..2_000 {
            let v = n.noise2(i as f32 * 0.002, 0.5);
            assert!((v - prev).abs() < 0.05, "jump at step {i}");
            prev = v;
        }
    }
}
