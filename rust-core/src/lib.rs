//! Native encrypted storage and local model transport. No UI, cloud, or bank access.
pub mod vault;
pub mod validation;
pub mod ai;
pub type Result<T> = std::result::Result<T, String>;
