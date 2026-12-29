# kakunouko（格纳库）

SlassGear 桌面工具共用的下载、组件和更新。

> **尚未可用。** 目前只有组件清单解析、更新记录验签和 `kakunouko lock check`，还不能下载或安装。

- `kakunouko`：命令行程序，随各工具分发。
- `libkakunouko`：供工具集成的核心。工具只需要它，不需要启动器。
- 格纳库：以后管理所有 SG 工具的启动器，还没有开始。

```
go build ./cmd/kakunouko
./kakunouko lock check examples/rift-frame.components.json
```

## 两份文件

| | 组件清单 | 更新记录 |
|---|---|---|
| 回答 | 这个版本需要哪些运行包和模型 | 有没有新版本、有什么公告 |
| 位置 | 随应用打包 | 放在网站，可以有多个镜像 |
| 为什么可信 | 和应用代码一起安装 | Ed25519 签名，公钥内置在应用 |
| 样例 | [rift-frame.components.json](examples/rift-frame.components.json) | [release-payload.json](examples/release-payload.json) |

组件清单不从网上更新：换组件就要发应用新版本，所以每个版本用什么是确定的。

## 组件清单

- `kind: model`：单个文件，按 `path` 放进共用模型目录（默认 `~/Models/shared`）。
- `kind: pack`：一个压缩包，可以分卷（`files` 按顺序拼接）。解压后 `checks` 里的文件必须都在。压缩包里只有一个顶层文件夹时，去掉这一层。
- `platform`：`windows-x64`、`linux-x64` 或 `any`。同一 `id` 每个平台一条。
- `sources`：按顺序尝试。只决定从哪里下载，内容由大小和 SHA-256 决定。GitHub 的国内镜像、HF-Mirror 由 libkakunouko 统一加，不写进清单。
- `huggingface` 的 `revision` 必须是提交号，不能是 `main`。
- `adopt`：旧版安装留下的凭据。对得上就原地沿用，不重新下载。
- `features`：界面上的一项功能需要哪些组件。
- 不认识的字段直接报错。

运行包装在共用目录 `components/<id>-<内容摘要>/`（Windows 为 `%LOCALAPPDATA%\SlassGear`，Linux 为 `~/.local/share/slassgear`）。摘要只由文件内容算出，所以两个工具锁定相同内容时共用一份，应用升级而内容没变时不用重下。安装后只读。

## 更新记录

网站上的文件是 `{"payload": "<base64>", "signatures": [{"key": "…", "signature": "<base64>"}]}`，签的是 `payload` 解码后的原始字节。

- 应用内置两把公钥，平时用一把，另一把离线备用；私钥不放网站服务器，也不放 CI。
- `sequence` 每次发布加一。应用拒绝比见过的更小的值，防止有人用旧记录骗用户降级。
- `files` 只列能在应用内更新的安装包，用 SHA-512（electron-updater 使用的算法）。
- `notices` 是公告，必须写到期时间。

## 退回上一版

保留上一版的安装包，以及上一版还需要的组件。退回就是重新安装旧版，它自带的清单会找到原来的组件。

## 许可

[FSL-1.1-MIT](LICENSE)。
