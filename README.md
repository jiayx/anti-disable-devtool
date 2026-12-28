# Anti Disable DevTool

按站点阻止 [disable-devtool](https://github.com/theajack/disable-devtool) 启动的 Chrome 扩展。默认关闭，适用于自己开发或获授权调试的网页。

![开启保护后，弹窗展示上游版本和本页活动](docs/popup.png)

## 安装与使用

[下载最新安装包](https://github.com/jiayx/anti-disable-devtool/releases/latest/download/anti-disable-devtool.zip) · [查看版本说明](https://github.com/jiayx/anti-disable-devtool/releases/latest)

1. 打开 `chrome://extensions/`，开启「开发者模式」。
2. 选择「加载已解压的扩展程序」，选中仓库根目录或安装包解压后包含 `manifest.json` 的目录。直接运行扩展无需安装依赖。
3. 在普通 HTTP 或 HTTPS 页面打开扩展，开启「本站保护」。切换会刷新当前标签页，请先保存编辑中的内容。
4. 同一站点已打开的其他标签页需要刷新。弹窗显示「等待刷新」时可以直接点击「刷新页面」。

从 1.x 升级时，在扩展管理页重新加载扩展，再为所需站点开启一次保护。2.0 不读取或迁移旧版保存在网页里的设置。

## 保护范围

- 按协议、主机和端口区分站点。例如，启用 `https://example.com` 不会启用 `https://example.com:8443`、`http://example.com` 或子域名。
- 匹配的 iframe 独立生效。通过 Chrome 的 `matchOriginAsFallback` 支持由已启用来源创建的相关文档，例如 `srcdoc`。跨域 HTTP(S) 子页面按自身来源判断。
- 保留 F12、打开开发者工具、控制台、检查元素和查看源代码的常用快捷键。网页自己的右键、选择、拖拽、剪贴板和保存逻辑照常运行。浏览器保留的按键可能不会发送给页面。
- 弹窗显示当前顶层文档的统计快照。点击刷新图标可重新读取，刷新网页后重新计数。「阻止启动」按实际调用计数，「放行快捷键」按收到的非重复按键计数。控制台可运行 `window.__antiDisableDevtool.getStats()` 检查当前帧。
- 浏览器内部页面、Chrome 应用商店等受限页面不可用。

## 实现与边界

[上游 0.3.9 的初始化逻辑](https://github.com/theajack/disable-devtool/blob/4340fc88479e509c1fb9d040ff09eb970174ea82/src/main.ts) 先用 `Object.assign` 构造导出函数，再检查 `disable-devtool-auto`。自动调用可能早于全局赋值，打包后的模块也可以完全不访问全局变量。

`injector.js` 在已启用页面的主世界于 `document_start` 运行。它检查 `Object.assign` 返回的函数源码和导出属性，只对同时符合特征的初始化函数代理调用，并对直接赋给 `window.DisableDevtool` 的函数做兜底。被拦截的初始化返回 `{ success: false, reason: 'blocked by Anti Disable DevTool' }`。扩展不扫描 DOM，不改写定时器、事件注册方法、内联事件属性或 `Function` 构造器。

启用后页面能观察到 `Object.assign` 的变化。深度改写的打包产物、其他检测库、独立的页面交互限制和主动覆盖扩展钩子的脚本可能不受保护。弹窗统计来自页面主世界，仅用于诊断。

`background.js` 将启用的来源列表保存在 `chrome.storage.local`，用 `chrome.scripting` 持久化注册脚本。启动、更新或手动刷新待生效的页面时核对注册状态。若扩展重载时浏览器清除了注册，恢复完成前打开的标签页可能需要刷新。保存失败会尝试恢复原注册。扩展申请 HTTP(S) 站点访问权限以便在页面加载时执行，不向外部服务上传配置或统计。

## 开发

使用 Node.js 20+ 和 pnpm。测试在临时 Chromium 配置中加载真实扩展，用本地路由提供固定的 npm 发布包和测试页面。

```sh
pnpm install --frozen-lockfile
pnpm exec playwright install chromium
pnpm test
```

在有 `zip` 命令的 macOS 或 Linux 环境执行 `pnpm build`，生成仅包含运行文件的 `dist/anti-disable-devtool.zip`。测试时可用 `EXTENSION_PATH` 指定解压目录的绝对路径，或用 `POPUP_SHOTS` 指定弹窗截图输出目录。

## 发布

推送到 `main` 后，[GitHub Actions](https://github.com/jiayx/anti-disable-devtool/actions/workflows/release.yml) 会打包并在 Chromium 中测试解压后的扩展。发布新版本时，先提交 `manifest.json` 中的版本更新，待主分支测试通过后，使用带注释的标签发布。

```sh
tag="v$(node -p "require('./manifest.json').version")"
git tag -a "$tag"  # 在编辑器中填写本版发布说明
git push origin "$tag"
```

标签格式为 `v主版本.次版本.修订号`。版本匹配且安装包测试通过后，工作流会用标签注释创建 GitHub Release，附上同一份 `anti-disable-devtool.zip`。

## 许可证

MIT License
