# kakunouko（格纳库）

SlassGear 桌面工具共用的下载、组件和更新。

> **还没有工具在正式版本里使用。** `v0.x` 供各工具接入和测试，接口可能变化；共用目录的格式从 `v0.1.0` 起只做兼容扩展。

- `kakunouko`：命令行程序，随各工具分发。
- `libkakunouko`：供工具集成的核心和 Python、Electron、React 客户端。工具只需要它，不需要启动器。
- `kakunouko-release`：维护者用，列出安装包的大小和哈希，检查更新记录。
- 格纳库：管理本机所有 SG 工具的启动器，预览版，见[启动器](#启动器预览版)。

```
go build ./cmd/kakunouko
./kakunouko --lock components.json status
./kakunouko --lock components.json install
./kakunouko --lock components.json locations move models /mnt/big/models
```

不带参数运行会列出全部命令，都支持 `--json`。

## 两份文件

| | 组件清单 | 更新记录 |
|---|---|---|
| 回答 | 这个版本需要哪些运行包和模型 | 有没有新版本、有什么公告 |
| 位置 | 随应用打包 | 只放在官网 |
| 为什么可信 | 和应用代码一起安装 | 从内置的官网地址经 HTTPS 读取 |
| 样例 | [rift-frame.components.json](examples/rift-frame.components.json) | [release.json](examples/release.json) |

组件清单不从网上更新：换组件就要发应用新版本，所以每个版本用什么是确定的。

## 组件清单

- `kind: model`：单个文件，按 `path` 放进共用模型目录（默认 `~/Models/shared`）。
- `kind: pack`：一个压缩包，可以分卷（`files` 按顺序拼接）。解压后 `checks` 里的文件必须都在。压缩包里只有一个顶层文件夹时，去掉这一层。
- `platform`：`windows-x64`、`linux-x64` 或 `any`。同一 `id` 每个平台一条。
- `sources`：按顺序尝试。只决定从哪里下载，内容由大小和 SHA-256 决定。GitHub 的国内镜像、HF-Mirror 由 libkakunouko 统一加，不写进清单。
- `huggingface` 的 `revision` 必须是提交号，不能是 `main`。
- `adopt`：旧版安装留下的凭据。对得上就原地沿用，不重新下载。
- `features`：界面上的一项功能需要哪些组件；可选的 `title`（`zh-CN` 和 `en`）供启动器显示。`v0.1.0` 不认识 `title`。
- 不认识的字段直接报错。

- `unpacked_size`：可选，解压后的大小，用于检查空间；不写时按压缩包的两倍估计。

目录名里的摘要只由文件内容算出，所以两个工具锁定相同内容时共用一份，应用升级而内容没变时不用重下。应用不能改写装好的运行包。

## 共用目录

固定位置是 Windows 的 `%LOCALAPPDATA%\SlassGear` 和 Linux 的 `~/.local/share/slassgear`（可用 `SLASSGEAR_HOME` 换掉），只放很小的文件：

| 文件 | 内容 |
|---|---|
| `settings.json` | 各类位置、用户指定的模型文件、收编的旧安装、自定义镜像、没有做完的搬移、原地使用的离线包里有哪些模型、哪些只读文件夹里有过内容 |
| `verified.json` | 校验过的模型：大小、修改时间、SHA-256、是否由 kakunouko 安装 |
| `apps/<工具>.json` | 每个工具当前和上一版本用到的组件 |
| `adopted/` | 修复时与压缩包比对过的旧安装应有的文件 |
| `locks/` | 进程间的锁，进程结束即释放 |

占空间的内容可以放到别处：`models`（默认 `~/Models/shared`）、`components`、`updates`（默认都在固定位置下）。

- 每一类可以有多个文件夹。第一个接收新内容，其余只读取。
- 文件夹里的 `.slassgear-folder.json` 用来认出它。磁盘没有连接时报 `location.offline`，不会重新下载。它可能放着没有校验过的模型，所以只读取的文件夹不在时，找不到的模型同样报这个错误。不能写入的文件夹没有这个文件，所以另外记下它有过内容：之后变空就当作磁盘没有连接，从一开始就是空的则不影响安装。这个记录从新版本第一次看到其中的内容开始。只有原地使用的离线包例外：里面有什么在导入时记下了，其他模型不受影响。
- 用户指定的模型文件被删除（它的文件夹还在）就算没有安装；磁盘不在才报 `location.offline`。
- 搬移先复制、校验并写入磁盘，等其他工具都退出后才切换并删除原件。随时中断都不丢内容，两处都会读取；再次搬到同一位置就继续。
- 搬移时留在原处的：用户自己放入的模型（除非要求一起搬）、内容与正式文件对不上的 `.moving-*`、期间改动过的文件、指向别处的链接、其他位置的文件夹。新位置里有指回原文件夹的链接时报 `move.linked`，不改动任何文件。
- 不删除也不覆盖用户的文件。运行包文件夹里只有内容和 `.slassgear-files.json` 一致的文件（以及它们的 `__pycache__`）算我们的：大小和记录的修改时间（`modified_ns`）都相同就不再计算哈希，时间不同或旧版没有记录时按 SHA-256 判断；模型要由 kakunouko 安装，并且大小和修改时间没变。分不清的都保留。
- 替换运行包时，别人放进去的文件回到新运行包的同一路径；那里已有文件的（例如改过的配置）放到旁边的 `<运行包>-kept`。清理运行包后，别人的文件留在原处。
- 下载的临时文件（`.part`）和解压目录都在目标文件夹所在的磁盘。以前留下的 `.part` 会接着下载；内容不对时改名为 `.part-kept`，因为它可能是其他程序的。
- 不同版本的工具会同时使用这些文件，所以格式只能增加字段，不能改动已有的。

## 集成

工具启动 `kakunouko serve`，在标准输入输出上逐行收发 JSON。没有端口；标准输入关闭后它停止任务并退出。

每个 Release 附带 `kakunouko` 程序和下面三个客户端，用 `checksums.txt` 核对。不发布到 PyPI 或 npm。

| 客户端 | 用途 |
|---|---|
| `libkakunouko`（Python） | 工具的 worker 和命令行调用 `kakunouko` |
| `@slassgear/libkakunouko-electron` | 主进程调用 `kakunouko`；应用自身的更新和退回（NSIS、AppImage） |
| `@slassgear/libkakunouko-react` | “环境与模型”设置页和更新提示，中英文。应用实现 `Bridge` 和 `Updates` 两个接口 |

electron-builder 默认的 Windows 安装包在更新和卸载时清空整个安装文件夹，连同用户放进去的歌曲和模型。工具的打包配置必须加上 Electron 包里的这两项：

```json
"afterPack": "node_modules/@slassgear/libkakunouko-electron/nsis/installed-files.cjs",
"nsis": { "include": "node_modules/@slassgear/libkakunouko-electron/nsis/keep-files.nsh", "oneClick": false, "perMachine": false }
```

- 安装包里会有一份文件清单 `resources/installed-files.txt`，更新和卸载只删清单里的文件。程序开着或有文件被占用时（包括用户放在里面、正被播放器打开的歌曲），什么也不改就停下；应用内更新会弹窗说明，取消后重新打开旧版；只有应用内更新会结束工具自己退出后残留的进程，静默卸载（`/S`）会结束正在运行的工具。程序自带的文件即使被用户改过，也算程序的。
- 安装前先把整个文件夹改名为 `<文件夹> (kept files) 1`，装好后删掉其中旧版带来的文件，其余放回原处。旧版卸载失败就全部放回；中途断电的，下次安装时放回，装到别处也一样。同名文件不覆盖，留在改名后的文件夹里，安装界面会说明；静默安装不提示。指向别处的链接不跟进去。
- 没有清单的旧版，它的卸载程序会清空整个文件夹。工具要把这些旧版带过的全部文件写进 `installer/earlier-files.txt`：第一行 `# from <第一个> until <最后一个没有清单的版本>`，之后每行一个路径。没写的会当作用户的文件留下。
- 工具的 Windows CI 用 `node node_modules/@slassgear/libkakunouko-electron/nsis/check-installer.mjs <新安装包> <已发布的旧安装包>…` 检查：更新和卸载后，用户放进程序文件夹的文件都还在。
- 工具已有自己的 `include` 时，在里面 `!include` 这一份；自己的 `customUnInstall` 要先 `Call un.lookAtOwnFiles`，有文件被占用时它会停下卸载；`customHeader`、`customInit`、`customUnInit`、`customInstall`、`customRemoveFiles`、`customCheckAppRunning` 和 `customUnInstallCheck`（及 `…CurrentUser`）已被它使用。

没有这份清单的旧版由 `createUpdater` 把关：安装文件夹里有不属于安装包的内容就不更新，报 `update.inside`。退回到这样的旧版时也一样。

React 包使用应用自己的 Tailwind 4 颜色变量（`primary`、`muted`、`border` 等），需要在样式里加一行 `@source`，指向包内的 `dist`。

```
→ {"id":1,"method":"hello","params":{"protocol":1,"lock":"/…/components.json","version":"0.15.0"}}
← {"id":1,"result":{"protocol":1,"app":"rift-frame","platform":"linux-x64","version":"…"}}
→ {"id":2,"method":"install","params":{"feature":"h3-comfyui"}}
← {"id":2,"progress":{"stage":"download","component":"…","bytes_done":1,"bytes_total":9,"rate":1}}
← {"id":2,"result":{}}
```

| 方法 | 参数 |
|---|---|
| `status` | `feature`；`chosen` 表示用户为它指定过文件 |
| `install`、`repair` | `feature`；修复时 `replace` 允许替换用户放入或改动过的模型：新文件下载并校验后，占着位置的旧文件改名为 `<名称>-replaced`，在别处的不动。替换已安装的运行包要等其他打开的 `kakunouko` 退出，等不到时报 `store.inUse`。同一应用开着的第二个也算，所以修复前只留一个，例如先关掉 worker |
| `path` | `component` |
| `adopt` | `component`、`folder`：原地沿用旧安装。第一次修复时要下载压缩包来比对；有损坏就在自己的位置装一份新的，不改动旧安装 |
| `model.choose` | `component`、`path`：使用已有文件，空值取消 |
| `model.fetch` | `urls`、`path`、`sha256`、`tokens`：下载清单以外、由用户指定的模型（如 LoRA）。来源公布了哈希就校验；返回的 `verified` 说明是否校验过 |
| `locations.get` | |
| `locations.check` | `kind`、`path`：能否使用、剩余空间、搬移的大小；不改动任何内容 |
| `locations.set` | `kind`、`path`、`keep`（默认保留原来的文件夹）、`read_only`（只从这里读取模型，新内容仍放在原来的位置）。去掉原来的文件夹要等其他工具的下载，等不到时报 `store.busy` |
| `locations.move` | `kind`、`path`、`own`（连同用户放入的模型）。另一个工具正在搬移或清理并等待这个工具退出时，报 `store.busy` |
| `mirrors.get`、`mirrors.set` | `models`、`packs`：设置后只用这个地址 |
| `bundle.inspect` | `path`：离线包的文件夹 |
| `bundle.import` | `path`、`model_folder`（用户确认过的位置）、`reference`（模型留在离线包里直接使用） |
| `bundle.create` | `folder`、`features`、`platform`。文件夹里已有同名的其他文件时报 `move.conflict`，不覆盖 |
| `usage` | `locks`（可选）：其他已安装工具的组件清单，它们的新版本可能还没有启动过 |
| `clean` | `paths`、`locks`（同上）：只删除由 kakunouko 安装且没有工具需要的内容 |
| `checkup` | `feature` |
| `diagnostics` | `target`、`logs`：隐去用户名、路径和密钥的 ZIP |
| `release.check` | `urls`、`channel`、`target`、`max_age_seconds`；`current`（可选，替别的工具检查时写它的版本） |
| `cancel` | `id` |

错误的 `key` 是稳定的，由工具翻译；`cancelled` 表示被取消。

## 离线包

离线包就是一个文件夹：模型在 `models/<path>`，运行包的分卷直接放在旁边。能不能用只看文件是否与应用自己的组件清单一致，所以各工具以前发出的离线包仍可导入。导入时逐个校验 SHA-256。

## 更新记录

网站上的一个 JSON 文件，例如 `https://slassgear.com/downloads/rift-frame/release.json`。它没有签名：里面的哈希决定安装什么，所以只从官网读取，跳转后也必须是 HTTPS，不经过第三方镜像。

- `files` 只列能在应用内更新的安装包，用 SHA-512（electron-updater 使用的算法）。
- `files` 里的 `urls` 按顺序尝试，每个地址都以文件名结尾。GitHub 的国内镜像由 libkakunouko 加上；用户设置了 `packs` 镜像时，GitHub 的文件只用那个地址。内容对不上哈希、或一分钟没有数据，就换下一个。
- `version` 可以是预览版，如 `0.4.0-preview.1`，排在 `0.4.0` 之前。
- `previous`：可选，上一版的 `version` 和 `files`，本机没有保留安装包时用它退回。
- `notices` 是公告，必须写到期时间。

## 退回上一版

保留上一版的安装包，以及上一版还需要的组件。退回就是重新安装旧版，它自带的清单会找到原来的组件。

## 启动器（预览版）

`launcher/` 是格纳库的桌面启动器，在[官网](https://slassgear.com/downloads/#kakunouko)下载。它是可选的：工具不依赖它，删掉它不影响任何工具和模型。安装包没有签名。它能下载、安装和卸载工具；启动时检查自己和各工具的新版本，点击后才下载和安装；tar.gz 版不能替换自己，会打开下载页。

- 从 `apps/<工具>.json` 找到已安装的工具，可以打开、更新、退回上一版、检查并修复运行环境与模型。自己安装的工具要集成了 libkakunouko 并打开过一次；从格纳库装的马上就有。
- 列出其他 SG 工具，管理共用的模型、存放位置和磁盘占用；安装、修复、更新和搬移都在一个任务列表里依次进行。
- 修复一个工具的内容前要先关闭它。功能的名称取自工具自己的组件清单，没有时取自 `launcher/catalog.json`。
- 外观可选跟随系统（默认）、浅色、深色和 SlassGear；最后一种换成机库版面，只有深色。
- Rift Frame 和 Tape Deck 有「网盘离线包」按钮，打开官网下载页中对应的一行；网盘地址只写在官网。位置在 `launcher/catalog.json` 的 `offline`，官网改行的 id 时要一起改。
- `launcher/catalog.json` 里标了 `paused` 的工具显示「监修中」，不给下载入口；已经安装的照常使用。
- Ctrl K 搜索工具、离线包、页面和外观。
- 下载、校验、更新都由 `kakunouko` 和上面的客户端完成，和工具自己做没有区别，两边同时安装同一项也只下载一次。
- 安装工具用的也是更新记录，同样只认 SHA-512。默认装到 Windows 的 `%LOCALAPPDATA%\Programs\<工具>` 或 Linux 的 `~/Applications`，可以改；那里已经有东西时不覆盖，除非是卸载这个工具时留下的。能安装的工具在 `launcher/catalog.json` 里有 `program`（安装后的程序名，安装包的 appId 须为 `io.github.slassgear.<app>`）；`lock` 是安装包里组件清单的位置（`lockSince` 是从哪个版本起可用），有它就能在工具第一次打开前管理模型。启动器记下自己装了什么，Windows 上还读系统的安装登记，所以不集成 kit 的工具也能打开和更新，只是模型在工具自己的界面里管理。
- 卸载只删程序，不删共用内容。Windows 上运行工具自带的卸载程序，它会结束正在运行的工具，所以先确认系统登记的位置就是这个工具、它已经关闭。工具带有[文件清单](#集成)时只删清单里的文件，其余留下。没有清单的旧版会清空整个安装文件夹，所以里面有不属于安装包的东西（存放位置、模型、项目、其他工具、链接）就列出来，不卸载，也不更新到另一个没有清单的版本；新版带清单时照常更新，这些东西会留下。已发布的旧版带过哪些文件写在 `launcher/shipped`；不在其中的版本只看得出 `resources` 第一层以外的东西。为所有用户安装的会打开它自己的卸载窗口。Linux 的 AppImage 移到回收站。其他安装方式只显示位置。
- 更新记录的地址写在 `launcher/releases.json`，启动器自己用 `kakunouko-launcher`。没有写的、以及 `launcher/catalog.json` 里标为 `paused`（监修中）的不检查更新，也不能安装，只给出官网链接。

```
cd launcher
npm ci && npm run kit && npm run build
npm start
```

发布：改 `launcher/package.json` 的版本和 `launcher/RELEASE.md`，合并后推送 `launcher-v<版本>` 标签。测试通过后安装包作为预发布上传，kit 的版本仍是 Latest。官网更新下载页时会一并生成更新记录，之后用户才会收到更新；部署后运行 `Live updates` 工作流，用真实安装包验证（从 `tests/real-update.mjs` 的 `PREVIOUS`，即上一个正式发布的版本更新过来）。

## 许可

代码采用 [FSL-1.1-MIT](LICENSE)。SlassGear 的名称、标志、动画和机体图片（VI）不在本许可范围内，按 [LICENSE-VI.md](LICENSE-VI.md) 使用。
