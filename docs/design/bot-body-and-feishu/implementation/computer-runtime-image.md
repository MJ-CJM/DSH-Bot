# Bot 的电脑用哪款镜像

[设计总览](README.md) · [原设计](docker-images.md) · [验收记录](../../../acceptance/bot-computer-feishu-2026-12-28/computer.md)

2026 年 12 月 29 日更新。**只提供一款通用开发镜像。** 在 [Node 24 Bookworm Slim](https://github.com/nodejs/docker-node/blob/main/README.md#nodeslim) 上加入 Python、常用命令行工具和 C/C++ 编译链。使用者只选是否创建电脑、是否允许补装工具，无需挑选语言或用途。不同 Bot 复用相同的镜像，各自保留独立的任务、产物和工具版本。

## 选择依据

DSH 电脑有三个实际使用场景。用户可能直接发一条“用你的电脑分析这段数据”，也可能带样例和预期结果来做验证，或者要求 Bot 自己写程序、编译并运行。任务容器默认断网。因此首次构建应该一次备齐上述工作离不开的工具。按需安装仍负责专门的软件和库。

| 公开方案 | 从上游配方中看到的做法 | 对本项目的取舍 |
| --- | --- | --- |
| [OpenAI Codex Universal](https://github.com/openai/codex-universal) | [Dockerfile](https://github.com/openai/codex-universal/blob/main/Dockerfile) 使用 Ubuntu 24.04，预装编译链、Git、文件检索和开发库，支持多种运行时。 | 采纳常用命令和编译工具一次备齐的做法。DSH 已有按 Bot 安装依赖的独立流程，可以省去通用镜像里的多语言版本管理和管理员工具。 |
| [Microsoft Dev Containers Universal](https://github.com/devcontainers/images/blob/main/src/universal/README.md) | [开发容器配置](https://github.com/devcontainers/images/blob/main/src/universal/.devcontainer/devcontainer.json)面向多种语言、交互式开发及 Conda 等工作流。[Debian 基础配置](https://github.com/devcontainers/images/blob/main/src/base-debian/.devcontainer/devcontainer.json)则单独组合常用功能。 | 保留一个可复用底座。暂不常驻 IDE、SSH 服务、容器引擎或全套 SDK。 |
| [Docker Official Images 的 buildpack-deps](https://github.com/docker-library/buildpack-deps/blob/master/debian/bookworm/Dockerfile) | 在 Bookworm 的源码管理层上增加编译器和多种开发头文件。 | 采纳原生编译能力。选择本轮验证过的 Python、SQLite、OpenSSL、libffi 与 zlib 开发头文件。 |
| [Node 官方 Slim](https://github.com/nodejs/docker-node/blob/main/README.md#nodeslim) | 提供 Node 运行环境并精简其他包。 | 现有电脑服务、安装器和运行器都使用 Node。沿用已验证的基础层、架构和启动方式，显式补齐工具，便于复现。 |

上游比较基于公开源码和文档。下表来自这台 Mac 的 Linux ARM64 Docker 引擎，测的是 DSH 自己的配方，未下载横评上游成品。体积取 Docker 镜像的 `.Size`，共享层、压缩传输和物理磁盘新增量会使实际占用不同。构建时间是一次观测，网络和缓存状态会影响结果。

| 本机方案 | 镜像字节数 | 本次测量 | 能力 |
| --- | ---: | ---: | --- |
| 现有电脑的旧版 | 430,769,920 | 已存在 | 作为升级前基准 |
| 日常命令行候选 | 673,162,539 | 3 分 28 秒 | 脚本、检索、数据整理、归档 |
| 通用开发候选 | 1,161,114,226 | 6 分 09 秒 | 在前者基础上增加编译、链接、构建工具和开发头文件 |
| **实装成品** | **1,161,187,357** | 缓存命中，双 Bot 准备约 1.85 秒 | 47 个经检查的命令，含实际运行的服务脚本和工具清单 |

相对命令行候选，编译支持增加约 488 MB。选择这个成本的原因是断网任务也能构建并运行 C/C++，还能使用 Python 开发头文件做本地验证。新增多个 Bot 不需要按数量复制这一基础层。

## 自带与按需安装

[唯一的 Dockerfile](../../../../packages/dsh-bot/computer/Dockerfile)固定基础层摘要，并把 Debian 和 Debian Security 软件源固定在[同一天的快照](https://snapshot.debian.org/)。本次为 `20261218T000000Z`。构建时逐项执行 `command -v`，缺少任一声明命令会导致构建失败。下表是清单中的命令入口，部分命令来自同一个软件包。

| 用途 | 已检查的命令 |
| --- | --- |
| Shell、Node 与 Python | `sh bash corepack node npm npx python python3 pip pip3` |
| 版本管理、检索和文本处理 | `git diff patch rsync find fd rg grep sed awk` |
| 数据、文件与归档 | `jq sqlite3 bc file less tree xxd tar gzip bzip2 xz zstd zip unzip` |
| 传输、进程与校验 | `curl wget ps timeout time sha256sum shellcheck` |
| 编译与构建 | `make gcc g++ cmake ninja pkg-config` |

- 电脑服务启动时读取清单，设置页分别显示「镜像自带工具」和「按需安装的工具」。主会话与获授权的通道获得当前实际可用的清单。旧服务没有上报清单时，界面不显示虚构数量。
- Python 已有 `venv`。需要第三方库时，电脑按权限和配额准备 Python 包、npm 包或预先配置来源及校验值的命令行工具。关闭增量安装后，自带命令仍可用。检测到命令只代表已安装，Corepack 或 npx 临时获取未缓存的软件包仍受断网限制。
- 安装器和服务各用独立身份。执行器 UID 4102，仅在任务期间持有可执行的专用工作目录。原临时空间预算分给 `/tmp` 和 `/work`，前者继续 `noexec`，后者使用 `exec,nosuid,nodev` 和权限 `0700`，允许启动自己编译的程序。两者都是[临时挂载](https://docs.docker.com/engine/storage/tmpfs/)，任务一结束即销毁。需保留的文件必须作为产物明确交回。
- 任务容器保持网络关闭、根文件系统只读、移除 Linux capabilities 和禁止获取额外权限。即使有 curl、wget，也无法通过任务容器直接联网。项目目录、Docker 套接字、电脑管理密钥与用户主目录均不挂载给任务。
- 镜像配方和软件源快照需随维护版本更新。新电脑自动使用新配方。已开机的电脑继续使用当前版本，避免中途中断。待任务全部结束后，到「管理电脑」关机再重新启动即可换用新配方。资料卷保留。切换前请检查绑定它的通道规则，电脑版本变化后须在规则中重新保存授权。

## 验证边界

[运行验收](../../../acceptance/bot-computer-feishu-2026-12-28/computer.md)列出构建、联网补装、断网执行、异常恢复、旧服务和旧会话试验。本轮没有运行 Linux AMD64、虚拟机和实体机后端。以后接入其他后端时，应由实际服务报告可用命令，沿用同一可选绑定与任务回执接口。
