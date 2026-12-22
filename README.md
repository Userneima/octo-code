# octo-code

**An unofficial fork based on the [T3 Code](https://github.com/pingdotgg/t3code) source code.** It is not affiliated with, endorsed by, or maintained by T3 Tools, Inc. "T3 Code" and its logos are trademarks of T3 Tools, Inc.; see [TRADEMARK.md](TRADEMARK.md).

This is my personal build. I change things I run into in daily use, and build a few ideas from the official issues and discussions that I wanted to use right away. It is based on the official `v0.1.15` release. [Download octo-code for Apple Silicon Macs](https://github.com/Userneima/octo-code/releases/latest). Extract the ZIP and open `Start.command` to run the web app locally. The build is ad hoc signed and has not been notarized by Apple. macOS may block launch.

[中文说明](#中文说明)

## What's different

### Agents and collaboration

- Create agents from templates, edit their profiles and memory, and send group messages to everyone or to specific members. Open the attention list for approvals and questions.
- Compare two conversations side by side, pin project folders, and pick elements in the streamed browser to add context to a draft.
- The native mobile source includes agent groups, project ordering, browser picking, MCP status, thread groups, per-thread stash and standalone child threads. The downloadable ZIP runs the local web app on Apple Silicon Macs. It does not include an iOS app.

### Sidebar

- Drag project folders into a manual order.
- Drag threads to reorder them inside a folder, or drop them on another project's folder to move them there (with a confirmation, and ⌘Z to undo for 5 seconds).
- Drag a thread under another thread to group it as a child, e.g. a project thread with its sub-tasks underneath.
- Child threads you can keep talking to are indented under their parent; internal model subagents are not listed.
- Fold a whole group of project folders at once.
- Select several threads and put them in a named group. Groups can be renamed, folded or dissolved; threads from several projects on one host are listed above the projects.
- Turn a child thread into a standalone thread by dragging it to the top of the sidebar or from its context menu. Its history and its own children stay with it.
- Stash a draft for the current thread or in a global stash (⌘S), and move items between the two.
- On touch screens, swipe a thread row in the web app for the same actions as the mobile app (settle / unsettle / wake, snooze).
- The machine warning at the bottom of the sidebar only appears when the disk is nearly full. CPU, I/O and memory pressure no longer nag; the thread details panel still shows machine load.

### Thread ownership

- Move an idle thread into another project (including a thread with no project). Its child threads move with it, and its next turn runs in the target project's root.
- `delegate_task` can run a local child thread in another project while the child stays listed under the coordinating thread.

### Reading threads

- Select text in a reply and pin it. Pins sit at the top right of the thread; hover to read, click to jump back.
- Send selected reply text to a side chat.
- Cite text selected inside rendered HTML.
- History stays expanded while you read (a setting controls auto-collapse).
- Scrolling up keeps loading earlier turns until the start of the thread; no "load earlier" button.
- Markdown files open rendered by default.

### Desktop and scheduled tasks

- Open files in Obsidian (only for files inside an Obsidian vault) or the system default app.
- Open at login.
- Scheduled tasks accept custom cron rules, and a "China statutory workdays (including make-up workdays)" option based on open holiday data, with no model call.
- A scheduled task can run a check command first and skip the run when there is nothing new.
- Clock-time schedules follow the machine's current time zone.

### Usage and cost

- The usage page shows Antigravity quota (from the official `agy usage` command) and an estimate of WorkBuddy limits from its local session logs.
- OpenCode does not report when its prompt cache expires, so the server estimates it: before the cache expires an idle thread wraps up once, and it is compacted when you come back.

### Privacy and self-hosting

- Builds of this fork send no usage data by default (product analytics, relay tracing and update checks are off, and Settings says so).
- In-app server updates from the official channel are refused. A newer locally built package is installed at startup once all threads are idle, after a database snapshot, and rolls back automatically if it fails to start.
- Web UI settings (language, theme, sidebar) can be shared through the host, so a different browser sees the same setup.
- In the web app, dropping a file over the attachment limit inserts its path instead: the local server finds the file by name with Spotlight and checks its size and modified time. It only works when connected to the local server with full access.

## Building

Build from source the same way as upstream: see [docs/operations/00_development.md](docs/operations/00_development.md). Everything else in this repository (docs, architecture, contribution rules) is inherited from upstream.

## License

Source code is MIT, as upstream ([LICENSE](LICENSE)). The license does not cover T3 Tools, Inc.'s trademarks or branding.

---

## 中文说明

**这是基于 [T3 Code](https://github.com/pingdotgg/t3code) 源码改的非官方版本**，和 T3 Tools, Inc. 没有任何关系，也不是他们维护或认可的。「T3 Code」名称和图标是 T3 Tools, Inc. 的商标，见 [TRADEMARK.md](TRADEMARK.md)。

这是我自用的版本：改的是我日常使用中碰到的问题，另外从官方 issue 和讨论区挑了几个想马上用上的建议先做出来。基于官方 `v0.1.15` 正式版。[下载 Apple 芯片 Mac 版](https://github.com/Userneima/octo-code/releases/latest)。完整解压 ZIP 后，双击 `Start.command`，就能在浏览器里使用。程序未经 Apple 公证，macOS 可能拦截启动。

### 改了什么

**智能体和协作**

- 从模板创建智能体，编辑身份和记忆，在群聊里点名、群发或引用回复，集中处理审批和提问。
- 两条对话可并排查看，项目可以置顶，浏览器预览里能选取网页元素加入草稿。
- 手机端源码包含智能体群聊、项目排序、网页元素选取、MCP 状态、对话小组、按对话暂存和独立子对话。下载包仅提供 Apple 芯片 Mac 上运行的本机网页版，不含 iOS 安装包。

**侧边栏**

- 项目文件夹可以拖动，手动排序。
- 对话可以在文件夹里拖动排序，也可以拖到别的项目文件夹上，确认后移过去，5 秒内可以 ⌘Z 撤回。
- 把一条对话拖到另一条下面，变成它的子对话，比如一条项目对话下面挂着各个子任务。
- 能接着聊的子对话缩进挂在父对话下面，模型内部的子智能体不列出来。
- 一组项目文件夹可以整组折叠。
- 网页版在触屏上可以左滑对话行，操作和手机 App 一样（收尾、取消收尾、唤醒、稍后）。
- 侧边栏底部只在磁盘快满时提醒，CPU、读写和内存紧张不再提示；对话详情面板里照样能看到机器负载。
- 多选对话后可以设为带名字的小组，小组能改名、折叠和解散；同一台主机跨项目的小组显示在项目列表上方。
- 子对话可以拖到侧边栏顶部或从右键菜单转为独立对话，历史记录和它自己的子对话一起保留。
- 草稿可以按 ⌘S 暂存到当前对话或全局暂存，两边可以互相移动。

**对话归属**

- 空闲的对话可以挪到别的项目（没有项目的对话也行），子对话跟着一起走，下一轮在目标项目的根目录里跑。
- `delegate_task` 可以让本机子对话在别的项目里跑，子对话仍然挂在总控对话下面。

**读对话**

- 选中回复里的一段可以钉成图钉，图钉列在对话右上角，鼠标悬停展开，点击跳回原文。
- 选中的回复文字可以拿去开旁聊。
- HTML 渲染里选中的文字也能引用。
- 翻看历史时不会自动折叠（设置里可以改回来）。
- 往上滑会一直加载到对话最早的消息，不用点「加载更早的轮次」。
- Markdown 文件默认按渲染后的样子打开。

**桌面和定时任务**

- 文件可以用 Obsidian（只对 Obsidian 库里的文件出现）或系统默认应用打开。
- 可以开机自动启动。
- 定时任务支持 cron 规则，还有「中国法定工作日（含调休）」选项，用的是开源的放假数据，不调用模型。
- 定时任务可以先跑一个检查命令，没有新东西就跳过这次。
- 按钟点设的定时任务跟着本机当前时区算。

**额度和花费**

- 用量页能看到 Antigravity 的额度（读官方 `agy usage` 命令）和 WorkBuddy 的额度估算（读本机会话记录）。
- OpenCode 不会告诉你提示缓存什么时候过期，服务端自己估：快过期时让空闲对话先收尾一次，回来时自动压缩。

**隐私和自己部署**

- 这个版本默认不往外发任何使用数据（产品使用事件、中继追踪、更新检查都关掉，设置页里会显示已关闭）。
- 不接受官方渠道的在线更新。本机编好的新版本，会等所有对话都空闲了，先给数据库拍快照再装；新版本起不来会自动退回旧版。
- 网页版的界面设置（语言、主题、侧边栏）可以存到主机上，换个浏览器打开也是同一套。
- 网页版拖进超过附件上限的文件时，会改成填文件路径：本机服务端用 Spotlight 按文件名找到它，再用大小和修改时间核对。只在连接本机服务端、完全访问时生效。

### 怎么编译

和官方一样从源码编，见 [docs/operations/00_development.md](docs/operations/00_development.md)。仓库里的其他内容（文档、架构、贡献规则）都沿用官方。

### 许可

源码和官方一样是 MIT 许可（[LICENSE](LICENSE)），许可不包括 T3 Tools, Inc. 的商标和品牌。
