# kakunouko

SG 桌面工具共用的下载、组件和更新。格式和规则见 [README.md](README.md)，改动时同步更新。

- `make help`：常用快捷命令；`make dev` 启动开发版启动器（用真实设置），`make dev-demo` 用仓库内的隔离目录。
- `go vet ./... && go test -race ./...`：检查与测试（Go 1.24+）。
- `python3 -m unittest discover -s libkakunouko/python/tests`：Python 客户端测试，会先构建并运行真实程序。
- `cd libkakunouko/electron && npm ci && npm run build && npm test`；`npm run test:update` 用真实安装包更新再退回，`npm run test:managed` 替别的工具更新（Linux 都需要显示器或 `xvfb-run`）；`npm run test:keep` 用真实安装包检查用户文件不会被删（只能在 Windows CI 跑）。
- `cd libkakunouko/react && npm ci && npm run build && npm test`：设置页测试，需要 `npx playwright install chromium-headless-shell`；`SHOTS=<目录>` 保存截图。
- `cd launcher && npm ci && npm run kit && npm run build && npm test && npm run test:e2e`：启动器（推送 `launcher-v*` 标签发布）；`npm run pack` 打包，之后 `npm run test:update` 用真实安装包装一个工具并更新启动器（`-- --live` 走线上官网），`KAKUNOUKO_LAUNCHER_TEST_EXECUTABLE=<程序>` 让 E2E 测安装包。标志、动画和机体图片来自依赖 `slassgear-vi`，在 [SlassGear/slassgear-vi](https://github.com/SlassGear/slassgear-vi) 修改。
- 推送 `v*` 标签即发布：CI 通过后上传程序、Python wheel、两个 npm 包和 `checksums.txt`。
- `CGO_ENABLED=0 go build -trimpath ./cmd/...`：构建，发布目标为 windows-x64 与 linux-x64。
- 组件目录名和共享目录格式已在用户磁盘上，只能兼容地扩展。
