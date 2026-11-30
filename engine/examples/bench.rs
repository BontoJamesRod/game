//! Native throughput benchmark for the simulation step.
//!
//! Run with `npm run bench` (or `cargo run --release --example bench`).
//! The player circles the arena and pulses periodically so every code path
//! (wake, magnet, separation, shockwaves) is exercised.

use driftlight_engine::World;
use std::time::Instant;

const DT: f32 = 1.0 / 120.0;

fn main() {
    println!("Driftlight engine benchmark (1920x1080 arena, fixed 120 Hz step)\n");
    println!(
        "{:>10} | {:>12} | {:>14} | {:>16}",
        "particles", "us / step", "ns / particle", "max 120 Hz load"
    );
    println!("{}", "-".repeat(62));

    for &n in &[5_000usize, 10_000, 20_000, 40_000, 80_000] {
        let mut w = World::new(7, 1920.0, 1080.0, n);
        w.start();
        // Keep the run alive so the measurement covers live gameplay.
        w.player.health = u32::MAX;
        let target = |k: usize| {
            let a = k as f32 * 0.01;
            Some((960.0 + a.cos() * 500.0, 540.0 + a.sin() * 300.0))
        };
        for k in 0..240 {
            w.set_target(target(k));
            w.step(DT);
        }

        let steps = 1_200;
        let t0 = Instant::now();
        for k in 0..steps {
            w.set_target(target(k));
            if k % 30 == 0 {
                w.player.energy = 100.0;
                w.request_pulse();
            }
            w.step(DT);
        }
        let per_step = t0.elapsed().as_secs_f64() / steps as f64;
        // Share of an 8.33 ms frame budget spent simulating one 120 Hz step.
        let load = per_step / DT as f64 * 100.0;
        println!(
            "{:>10} | {:>12.1} | {:>14.1} | {:>15.1}%",
            n,
            per_step * 1e6,
            per_step * 1e9 / n as f64,
            load
        );
    }
}
