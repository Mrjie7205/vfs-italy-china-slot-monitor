# VFS Italy China Slot Monitor

> 非官方、仅限本机使用的低频预约提醒工具。Unofficial, local-only, low-frequency appointment availability monitor for the VFS Italy-in-China portal.

它由一个无第三方依赖的 Node.js 本地值守台和一个 Manifest V3 Chrome 扩展组成。用户必须自行登录并完成人机验证；工具只在现有的正常 Chrome 登录会话里轮换检查广州、长沙、福州、深圳四个签证中心。

## 设计边界

- 不保存 VFS 账号或密码；
- 不读取邮箱、OTP、Cookie 或浏览器会话文件；
- 不识别或绕过 CAPTCHA、Turnstile、Cloudflare 等安全验证；
- 不使用代理池、账号轮换、指纹伪装或直接私有 API；
- 不自动占号、填写申请、提交、付款或订位；
- 发现可能有号、验证码或访问限制时立即停止自动操作并提醒。

本项目与 VFS Global、意大利使领馆无隶属或授权关系。使用者必须自行确认并遵守适用于其访问路径的最新条款。VFS 的公开条款将网站描述为供个人使用，并保留暂停访问的权利；部分条款还明确禁止绕过或干扰网站安全功能。

## 功能

- 在正常 Chrome 的已登录预约详情页中，每次只检查一个中心；
- 不刷新页面，不打开并行窗口；
- 可在本地值守台设置固定或随机轮询间隔，随机范围精确到秒；
- 展示上次检查时间、结果、链接、下一中心和倒计时；
- 保存本机 CSV 历史记录；
- 登录过期、疑似号源和访问限制使用 Windows 桌面弹窗提醒；
- 登录过期后每 60 秒只检查预约详情页是否恢复，人工登录后自动续跑；
- 普通加载异常及用户正在操作页面时，短暂等待后重试同一中心。

安全默认值为每 12—18 分钟检查下一个中心。最低可设为 1 分钟，但不建议长期使用短间隔。

## 系统要求

- Windows 10 或 Windows 11；
- Google Chrome；
- Node.js 20 或更高版本；
- VFS 中国申请意大利签证的正常个人账号。

项目运行时没有 npm 第三方依赖，也不会下载额外浏览器。

## 安装

1. 下载 GitHub Release 压缩包并解压，或克隆仓库。
2. 安装 [Node.js 20+](https://nodejs.org/)。
3. 在 Chrome 打开 `chrome://extensions/`。
4. 打开“开发者模式”，点击“加载已解压的扩展程序”。
5. 选择项目中的 `chrome-companion` 文件夹。
6. 双击 `start.bat`。首次启动会从 `config.example.json` 创建本机 `config.json`，并打开 `http://127.0.0.1:8787`。
7. 在正常 Chrome 中手动登录 VFS 并进入 `/chn/zh/ita/application-detail`。
8. 在本地值守台点击“继续监测”。

停止后台服务时双击 `stop.bat`。更新扩展代码后，需要在 `chrome://extensions/` 对该扩展点击一次“重新加载”。

## 轮询与暂停规则

| 情况 | 行为 |
| --- | --- |
| 正常无号 | 按设定的随机或固定间隔轮换到下一中心 |
| 用户正在操作预约页 | 不点击；短暂等待后重试同一中心 |
| 下拉加载失败或结果不确定 | 短暂等待后重试同一中心 |
| 登录状态失效 | 每 60 秒仅检查预约详情页是否恢复；不操作登录页 |
| CAPTCHA、403201 或疑似访问限制 | 停止自动操作并弹窗，等待人工确认 |
| 可能有号 | 立即弹窗并暂停，等待人工确认 |
| 电脑休眠、Chrome 或本地服务关闭 | 不进行检查 |

## 配置

值守台可以调整普通轮询频率。中心、类别和短重试规则位于本机的 `config.json`。该文件默认不提交到 Git，公开模板位于 `config.example.json`。

本地服务只监听 `127.0.0.1:8787`。运行状态和日志分别位于 `runtime/` 与 `logs/`，两者均被 Git 忽略。

## 项目结构

```text
chrome-companion/   Chrome Manifest V3 扩展
lib/                配置、结果分类与 CSV 工具
public/             本地值守台
scripts/            Windows 启停脚本
test/               Node.js 单元测试
config.example.json 安全默认配置
monitor.mjs         本地 HTTP 服务
```

## 验证

```powershell
npm test
npm run check
node --check chrome-companion\background.js
node --check chrome-companion\content.js
```

当前测试覆盖无号、可能有号、访问限制、URL 边界、频率校验、秒级随机、CSV 解析和公式注入防护。

## 隐私与安全

公开问题中请勿上传账号、OTP、Cookie、预约编号、个人材料或未打码截图。漏洞报告及贡献边界见 [SECURITY.md](SECURITY.md) 和 [CONTRIBUTING.md](CONTRIBUTING.md)。

## 类似项目

已有多种 Selenium、Playwright、Telegram 和浏览器脚本方案。本项目的差异是坚持本机、现有 Chrome 会话、人工验证、无账号凭据和不自动订位。详细对比见 [docs/SIMILAR_PROJECTS.md](docs/SIMILAR_PROJECTS.md)。

## License

[MIT](LICENSE)
