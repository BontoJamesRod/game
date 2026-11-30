//! Uniform spatial hash grid built with a counting sort.
//!
//! Rebuilding is O(n + cells) with no per-cell allocations: one pass counts
//! items per cell, a prefix sum turns counts into offsets, and a second pass
//! scatters item ids into one flat array. Neighbour queries then only visit
//! the 3x3 block of cells around a point.

pub struct SpatialGrid {
    cell: f32,
    cols: usize,
    rows: usize,
    /// `starts[c]..starts[c + 1]` is the slice of `items` that lives in cell `c`.
    starts: Vec<u32>,
    items: Vec<u32>,
    scratch: Vec<u32>,
}

impl SpatialGrid {
    pub fn new(width: f32, height: f32, cell: f32) -> Self {
        let mut g = Self {
            cell,
            cols: 0,
            rows: 0,
            starts: Vec::new(),
            items: Vec::new(),
            scratch: Vec::new(),
        };
        g.resize(width, height);
        g
    }

    pub fn resize(&mut self, width: f32, height: f32) {
        self.cols = ((width / self.cell).ceil() as usize).max(1);
        self.rows = ((height / self.cell).ceil() as usize).max(1);
        self.starts.clear();
        self.starts.resize(self.cols * self.rows + 1, 0);
    }

    #[inline]
    fn cell_of(&self, x: f32, y: f32) -> usize {
        let c = ((x / self.cell) as isize).clamp(0, self.cols as isize - 1) as usize;
        let r = ((y / self.cell) as isize).clamp(0, self.rows as isize - 1) as usize;
        r * self.cols + c
    }

    /// Rebuilds the grid from the particles listed in `ids`.
    pub fn build(&mut self, ids: &[u32], xs: &[f32], ys: &[f32]) {
        let cells = self.cols * self.rows;
        self.starts.iter_mut().for_each(|s| *s = 0);
        self.scratch.clear();
        for &id in ids {
            let c = self.cell_of(xs[id as usize], ys[id as usize]);
            self.scratch.push(c as u32);
            self.starts[c + 1] += 1;
        }
        for c in 0..cells {
            self.starts[c + 1] += self.starts[c];
        }
        self.items.clear();
        self.items.resize(ids.len(), 0);
        // `cursor` reuses the counting pass: write positions start at `starts[c]`.
        let mut cursor = self.starts.clone();
        for (k, &id) in ids.iter().enumerate() {
            let c = self.scratch[k] as usize;
            self.items[cursor[c] as usize] = id;
            cursor[c] += 1;
        }
    }

    /// Calls `f` with every item in the 3x3 block of cells around `(x, y)`.
    #[inline]
    pub fn for_each_near(&self, x: f32, y: f32, mut f: impl FnMut(u32)) {
        let c = ((x / self.cell) as isize).clamp(0, self.cols as isize - 1);
        let r = ((y / self.cell) as isize).clamp(0, self.rows as isize - 1);
        for rr in (r - 1).max(0)..=(r + 1).min(self.rows as isize - 1) {
            for cc in (c - 1).max(0)..=(c + 1).min(self.cols as isize - 1) {
                let cell = rr as usize * self.cols + cc as usize;
                let (s, e) = (self.starts[cell] as usize, self.starts[cell + 1] as usize);
                for &id in &self.items[s..e] {
                    f(id);
                }
            }
        }
    }

    pub fn len(&self) -> usize {
        self.items.len()
    }

    pub fn is_empty(&self) -> bool {
        self.items.is_empty()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::rng::Rng;

    #[test]
    fn finds_every_true_neighbour() {
        let mut rng = Rng::new(4);
        let n = 500;
        let xs: Vec<f32> = (0..n).map(|_| rng.range(0.0, 640.0)).collect();
        let ys: Vec<f32> = (0..n).map(|_| rng.range(0.0, 480.0)).collect();
        let ids: Vec<u32> = (0..n as u32).collect();
        let radius = 20.0;
        let mut g = SpatialGrid::new(640.0, 480.0, radius);
        g.build(&ids, &xs, &ys);
        assert_eq!(g.len(), n);

        for i in 0..n {
            let mut found = Vec::new();
            g.for_each_near(xs[i], ys[i], |j| found.push(j));
            for j in 0..n {
                let d = ((xs[i] - xs[j]).powi(2) + (ys[i] - ys[j]).powi(2)).sqrt();
                if d < radius {
                    assert!(found.contains(&(j as u32)), "missed neighbour {j} of {i}");
                }
            }
        }
    }

    #[test]
    fn subset_build_ignores_other_ids() {
        let xs = [10.0, 12.0, 300.0];
        let ys = [10.0, 11.0, 300.0];
        let mut g = SpatialGrid::new(400.0, 400.0, 32.0);
        g.build(&[0, 2], &xs, &ys);
        let mut found = Vec::new();
        g.for_each_near(10.0, 10.0, |j| found.push(j));
        assert_eq!(found, vec![0]);
    }

    #[test]
    fn handles_out_of_bounds_points() {
        let xs = [-50.0, 9999.0];
        let ys = [-50.0, 9999.0];
        let mut g = SpatialGrid::new(100.0, 100.0, 10.0);
        g.build(&[0, 1], &xs, &ys);
        let mut found = Vec::new();
        g.for_each_near(0.0, 0.0, |j| found.push(j));
        assert_eq!(found, vec![0]);
        assert!(!g.is_empty());
    }
}
