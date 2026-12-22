yuchao-code / macOS Apple Silicon
Unofficial fork based on T3 Code. Not affiliated with, endorsed by, or maintained by T3 Tools, Inc.
Source: https://github.com/Userneima/yuchao-code/tree/@SOURCE_SHA@
The public build uses the yuchao-code name and icons. See LICENSE and runtime/client/third-party-licenses.json.

解压整个文件夹，双击 Start.command。浏览器打开后，根据需要连接自己已安装的编程助手。终端窗口保持打开，用 Control-C 停止。若浏览器没有打开，用终端显示的本机链接进入，配对信息请勿分享。
仅支持 Apple 芯片 Mac，使用独立数据目录 ~/.yuchao-code（用过改名前的 octo-code 时，继续使用原来的 ~/.octo-code），只监听 127.0.0.1:47832。程序采用临时签名，未经过 Apple 公证。

macOS 拦截时：先核对下载文件的 SHA256 与发布页 SHA256SUMS 一致。然后按住 Control 点 Start.command，选「打开」，再点「打开」。如果没有「打开」按钮，进入「系统设置 → 隐私与安全性」，在页面下方找到被拦下的 Start.command 或 t3，点「仍要打开」并输入密码，再双击 Start.command。只对这个文件夹放行，不要关闭系统的整体安全防护。也可以改用仓库里的源码自己构建。

Extract the full folder and open Start.command. Keep Terminal open and press Control-C to stop. If needed, follow the local link printed in Terminal. Keep pairing details private. Configure your own coding agents. Local storage: ~/.yuchao-code (or your existing ~/.octo-code from before the rename), loopback port 47832. Ad hoc signed, not notarized by Apple.

If macOS blocks launch: first check the download against SHA256SUMS on the release page. Then Control-click Start.command, choose Open, and confirm Open. If no Open button appears, go to System Settings > Privacy & Security, find the blocked Start.command or t3 near the bottom, click Open Anyway, enter your password, and open Start.command again. Allow only this folder; do not turn off macOS security protections. Building from source is an alternative.
