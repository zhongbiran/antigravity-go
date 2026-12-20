---
name: rust-hardware-protocol
description: Rust 与硬件/嵌入式开发规范：串口、USB/HID、BLE、二进制帧协议、FFI/unsafe 安全、no_std 固件约束及硬件 Mock 隔离。编写或审查 Rust 硬件/底层代码时触发。
---

# Rust Hardware Protocol

## 1. 文档与 Idiomatic Rust
- 引入或升级 crate（如 `tokio`、`tokio-serial`、`btleplug`、`rusb`、`bytes`、`nom`、`embassy`、`thiserror`）前，优先查阅 `Cargo.toml` 锁定版本的真实文档（文档 MCP 或本地源码），绝不凭记忆猜测 API。
- **强类型领域建模**：用 Newtype（如 `struct DeviceId(u32)`、`enum LinkState`）代替裸原始类型或布尔组合；禁止用无脑 `.clone()` 绕过借用检查。

## 2. 二进制协议、`unsafe` 与异步韧性
- **二进制帧解析**：显式声明字节序（`from_be_bytes` / `from_le_bytes`），禁止依赖宿主端序或未对齐强转；使用增量状态机 / `BytesMut` 处理半包、粘包、坏帧重同步与长度越界；CRC/校验和必须附带协议手册的真实字节向量（Golden Test Vector）单测。
- **零 Panic DoS 与 `unsafe` 边界**：生产路径严禁裸 `.unwrap()` / `.expect()`，统一返回结构化错误枚举；每处 `unsafe` 块或 FFI 边界必须紧跟 `// SAFETY: ...` 说明前置不变量，并封装在最小安全抽象内。
- **异步 I/O 安全**：所有读写必须带显式超时与 Cancellation Safety；断连重连采用指数退避；严禁在异步执行器线程执行阻塞 I/O 或持 `std::sync::Mutex` 跨 `.await`。

## 3. 嵌入式 `no_std` 分支（仅 MCU/固件生效）
- 禁止动态堆分配，使用栈定长数组或 `heapless` 容器；严格遵守外设 PAC/HAL 单例所有权；中断（ISR）共享状态必须通过临界区（critical section）或 Embassy 异步原语保护。

## 4. 硬件隔离与编译闸
- **严禁自动化单测直连现场真实硬件**：通过 `Transport` trait 抽象外设，用虚拟字节流/录制报文回放完成 100% 离线确定性测试。
- **最低验证命令**（交叉编译需额外运行 `--target <triple>` 检查）：
  ```bash
  cargo check --all-targets && cargo clippy --all-targets -- -D warnings && cargo test
  ```
