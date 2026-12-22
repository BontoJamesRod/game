//! # Driftlight engine
//!
//! A deterministic particle-field simulation compiled to WebAssembly. It has
//! no dependencies and no `wasm-bindgen`: the module exports a small C ABI
//! (functions prefixed `dl_`) and JavaScript reads the particle and state
//! buffers straight out of linear memory.
//!
//! ```text
//!  JS: dl_start / dl_start_seeded     ──► a run (any mode, or the daily)
//!  JS: dl_set_target / dl_request_pulse ──► World::step (fixed 120 Hz)
//!  JS: Float32Array(memory, dl_render_ptr) ◄── particles [x, y, size, tint]
//!  JS: Float32Array(memory, dl_state_ptr)  ◄── score, health, rings, events
//! ```

pub mod abi;
pub mod field;
pub mod grid;
pub mod mode;
pub mod mutator;
pub mod noise;
pub mod rng;
pub mod world;

pub use mode::Mode;
pub use mutator::Mutator;
pub use world::{Kind, Phase, World};

// ------------------------------------------------------------------ C ABI
//
// Every function taking `world: *mut World` requires a pointer returned by
// `dl_world_new` that has not been passed to `dl_world_free`. JavaScript owns
// the handle and is single-threaded, so there is never concurrent access.

#[inline]
unsafe fn world_mut<'a>(world: *mut World) -> &'a mut World {
    debug_assert!(!world.is_null(), "null world handle");
    // SAFETY: the caller guarantees `world` came from `dl_world_new` and is live.
    unsafe { &mut *world }
}

/// Layout version of the shared buffers; see [`abi::ABI_VERSION`].
#[unsafe(no_mangle)]
pub extern "C" fn dl_abi_version() -> u32 {
    abi::ABI_VERSION
}

/// Number of `f32` values in the state block.
#[unsafe(no_mangle)]
pub extern "C" fn dl_state_len() -> u32 {
    abi::state::LEN as u32
}

/// Allocates a world and returns an owning handle.
#[unsafe(no_mangle)]
pub extern "C" fn dl_world_new(seed: u32, width: f32, height: f32, capacity: u32) -> *mut World {
    Box::into_raw(Box::new(World::new(
        u64::from(seed),
        width,
        height,
        capacity as usize,
    )))
}

/// Frees a world. Passing null is a no-op.
///
/// # Safety
/// `world` must be null or a live handle from [`dl_world_new`].
#[unsafe(no_mangle)]
pub unsafe extern "C" fn dl_world_free(world: *mut World) {
    if !world.is_null() {
        // SAFETY: ownership returns to Rust exactly once.
        drop(unsafe { Box::from_raw(world) });
    }
}

/// # Safety
/// `world` must be a live handle from [`dl_world_new`].
#[unsafe(no_mangle)]
pub unsafe extern "C" fn dl_resize(world: *mut World, width: f32, height: f32) {
    unsafe { world_mut(world) }.resize(width, height);
}

/// Sets the steering target. `active == 0` lets the player coast.
///
/// # Safety
/// `world` must be a live handle from [`dl_world_new`].
#[unsafe(no_mangle)]
pub unsafe extern "C" fn dl_set_target(world: *mut World, x: f32, y: f32, active: u32) {
    unsafe { world_mut(world) }.set_target((active != 0).then_some((x, y)));
}

/// # Safety
/// `world` must be a live handle from [`dl_world_new`].
#[unsafe(no_mangle)]
pub unsafe extern "C" fn dl_request_pulse(world: *mut World) {
    unsafe { world_mut(world) }.request_pulse();
}

/// Starts a run of the given [`Mode`] id. Unknown ids play as Classic.
///
/// # Safety
/// `world` must be a live handle from [`dl_world_new`].
#[unsafe(no_mangle)]
pub unsafe extern "C" fn dl_start(world: *mut World, mode: u32) {
    unsafe { world_mut(world) }.start_mode(Mode::from_id(mode));
}

/// Ends any run and returns to the title screen.
///
/// # Safety
/// `world` must be a live handle from [`dl_world_new`].
#[unsafe(no_mangle)]
pub unsafe extern "C" fn dl_attract(world: *mut World) {
    unsafe { world_mut(world) }.attract();
}

/// Starts a seeded run (the daily challenge) with a [`Mutator`] id. Unknown
/// ids play as a normal run.
///
/// # Safety
/// `world` must be a live handle from [`dl_world_new`].
#[unsafe(no_mangle)]
pub unsafe extern "C" fn dl_start_seeded(world: *mut World, seed: u32, mutator: u32) {
    unsafe { world_mut(world) }.start_seeded(u64::from(seed), Mutator::from_id(mutator));
}

/// # Safety
/// `world` must be a live handle from [`dl_world_new`].
#[unsafe(no_mangle)]
pub unsafe extern "C" fn dl_step(world: *mut World, dt: f32) {
    unsafe { world_mut(world) }.step(dt);
}

/// # Safety
/// `world` must be a live handle from [`dl_world_new`].
#[unsafe(no_mangle)]
pub unsafe extern "C" fn dl_clear_events(world: *mut World) {
    unsafe { world_mut(world) }.clear_events();
}

/// Pointer to `particle_count * 4` floats. Stable for the world's lifetime.
///
/// # Safety
/// `world` must be a live handle from [`dl_world_new`].
#[unsafe(no_mangle)]
pub unsafe extern "C" fn dl_render_ptr(world: *mut World) -> *const f32 {
    unsafe { world_mut(world) }.render_buffer().as_ptr()
}

/// # Safety
/// `world` must be a live handle from [`dl_world_new`].
#[unsafe(no_mangle)]
pub unsafe extern "C" fn dl_particle_count(world: *mut World) -> u32 {
    unsafe { world_mut(world) }.len() as u32
}

/// Pointer to `dl_state_len()` floats. Stable for the world's lifetime.
///
/// # Safety
/// `world` must be a live handle from [`dl_world_new`].
#[unsafe(no_mangle)]
pub unsafe extern "C" fn dl_state_ptr(world: *mut World) -> *const f32 {
    unsafe { world_mut(world) }.state_buffer().as_ptr()
}

#[cfg(test)]
mod tests {
    use super::*;
    use abi::state;

    #[test]
    fn c_abi_round_trip() {
        unsafe {
            let w = dl_world_new(5, 640.0, 480.0, 2_000);
            assert!(!w.is_null());
            assert_eq!(dl_particle_count(w), 2_000);

            dl_start(w, 0);
            dl_set_target(w, 100.0, 100.0, 1);
            for _ in 0..240 {
                dl_step(w, 1.0 / 120.0);
            }

            let st = core::slice::from_raw_parts(dl_state_ptr(w), dl_state_len() as usize);
            assert_eq!(st[state::PHASE], Phase::Playing as u8 as f32);
            assert!(
                st[state::PLAYER_X] < 320.0,
                "player moved toward the target"
            );

            let render =
                core::slice::from_raw_parts(dl_render_ptr(w), 2_000 * abi::FLOATS_PER_PARTICLE);
            assert!(render.iter().all(|v| v.is_finite()));

            dl_world_free(w);
            dl_world_free(core::ptr::null_mut());
        }
    }

    #[test]
    fn seeded_start_through_the_c_abi() {
        unsafe {
            let w = dl_world_new(5, 640.0, 480.0, 2_000);
            dl_start_seeded(w, 20_261_222, Mutator::GlassCannon as u32);
            let st = core::slice::from_raw_parts(dl_state_ptr(w), dl_state_len() as usize);
            assert_eq!(st[state::MUTATOR], Mutator::GlassCannon as u8 as f32);
            assert_eq!(st[state::MAX_HEALTH], 1.0);
            assert_eq!(st[state::HEALTH], 1.0);
            dl_start_seeded(w, 1, 999);
            let st = core::slice::from_raw_parts(dl_state_ptr(w), dl_state_len() as usize);
            assert_eq!(st[state::MUTATOR], 0.0, "unknown ids play as a normal run");
            dl_world_free(w);
        }
    }

    #[test]
    fn version_matches_constant() {
        assert_eq!(dl_abi_version(), abi::ABI_VERSION);
        assert_eq!(dl_state_len() as usize, state::LEN);
    }
}
