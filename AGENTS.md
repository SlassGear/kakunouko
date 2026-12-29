# kakunouko

SG 桌面工具共用的下载、组件和更新。格式和规则见 [README.md](README.md)，改动时同步更新。

- `go vet ./... && go test -race ./...`：检查与测试（Go 1.24+）。
- `python3 -m unittest discover -s libkakunouko/python/tests`：Python 客户端测试，会先构建并运行真实程序。
- `CGO_ENABLED=0 go build -trimpath ./cmd/...`：构建，发布目标为 windows-x64 与 linux-x64。
- 组件目录名和共享目录格式已在用户磁盘上，只能兼容地扩展。
