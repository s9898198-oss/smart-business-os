# UNSLOP UI 在 Smart Business OS 的使用規則

> 2026-12-11 加入。對應 DESIGN_SYSTEM.md §1.1、§5。

1. **只採用「AI 感評分＋找實物概念＋三種方向」流程。** 本專案是電腦＋手機的營運後台，不是 iPhone 展示 App。
2. **不採用 shaders 材質／光影效果**（WebGPU、Glow、Glass、Aurora 等）。DESIGN_SYSTEM.md 禁止發光與玻璃擬態，也避免外部 CDN 腳本（cdn.jsdelivr.net）進到正式網站。
3. 掃描與錄影腳本（kit）需要登入 Sketchry 下載，連結含個人帳號金鑰，**不可提交到 Git**。kit 解壓後放在 `unslop/kit/`（已列入 .gitignore），第一次執行前先逐行檢查。
4. 評分結果記錄在 `docs/TEST_REPORT.md`。
