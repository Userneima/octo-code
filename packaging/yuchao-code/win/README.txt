yuchao-code / Windows x64
Unofficial fork based on T3 Code. Not affiliated with, endorsed by, or maintained by T3 Tools, Inc.
Source: https://github.com/Userneima/yuchao-code/tree/@SOURCE_SHA@
The public build uses the yuchao-code name and icons. See LICENSE and runtime/client/third-party-licenses.json.

先在 zip 文件上点右键 →「属性」，勾选「解除锁定」后确定，再解压整个文件夹，双击 Start.cmd。浏览器打开后，根据需要连接自己已安装的编程助手。命令行窗口保持打开，用 Ctrl+C 停止。若浏览器没有打开，用窗口里显示的本机链接进入，配对信息请勿分享。
适用于 64 位 x64 Windows，使用独立数据目录 %USERPROFILE%\.yuchao-code（用过改名前的 octo-code 时，继续使用原来的 .octo-code），只监听 127.0.0.1:47832。程序没有代码签名，这个版本在 macOS 上交叉构建，作者没有在 Windows 实机上测试过。

Windows 拦截时：先核对下载文件的 SHA256 与发布页 SHA256SUMS 一致（PowerShell：Get-FileHash yuchao-code-windows-x64.zip）。出现「Windows 已保护你的电脑」时，点「更多信息」，再点「仍要运行」。不要关闭 SmartScreen 或杀毒软件。也可以改用仓库里的源码自己构建。

Right-click the zip, choose Properties, tick Unblock, then extract the full folder and open Start.cmd. Keep the window open and press Ctrl+C to stop. If needed, follow the local link printed in the window. Keep pairing details private. Configure your own coding agents. Local storage: %USERPROFILE%\.yuchao-code (or your existing .octo-code from before the rename), loopback port 47832. The build is not code signed. It was cross-built on macOS and has not been tested on a real Windows machine.

If Windows blocks launch: first check the download against SHA256SUMS on the release page (PowerShell: Get-FileHash yuchao-code-windows-x64.zip). When "Windows protected your PC" appears, click More info, then Run anyway. Do not turn off SmartScreen or antivirus. Building from source is an alternative.
