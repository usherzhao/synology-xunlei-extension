# 群晖迅雷一键推送（Synology Xunlei Extension）

[![Manifest V3](https://img.shields.io/badge/Chrome%20%2F%20Edge-Manifest%20V3-0ea5e9.svg)](#)
[![License: MIT](https://img.shields.io/badge/License-MIT-22c55e.svg)](LICENSE)

一款专为 **群晖 Synology NAS 官方迅雷套件（`pan-xunlei-com`）** 开发的 Edge / Chrome 浏览器扩展。点击网页中的 `magnet:?` 磁力链接或使用右键菜单，即可直接推送到局域网群晖 NAS 迅雷开始下载，无需再复制链接来回切换页面。

## 功能亮点

- **左键点击拦截**：点击网页上的 `magnet:?` 链接直接接管推送，不再唤起本地软件。
- **点击拦截双模式自由切换**：
  - 开启网页磁力点击拦截后，可在扩展面板直接切换点击后的执行方式：**「⚡ 一键上传」** 或 **「📂 弹出选择文件窗口」**；
  - 无论当前处于哪种模式，按住 **`Alt + 左键点击`** 磁力链接均可临时反转执行方式（一键上传 ↔ 弹窗选文件）；
  - 弹窗选文件内置「全选 / 仅视频 / 大于自定义 MB / 全不选」快捷筛选。
- **自定义小文件体积过滤**：支持自定义 MB 过滤阈值（实时保存生效），一键直下时自动跳过种子附带的广告/宣传小文件，并在全不匹配时保底保留最大文件。
- **右键菜单 & 批量手动粘贴**：支持右键磁力链接或选中文本推送；工具栏弹窗支持一次粘贴多行磁力链接批量发送。
- **无感鉴权与自动续期**：
  - 复用浏览器已有群晖 DSM 登录态，后台通过 `declarativeNetRequest` 会话规则自动补齐 `Cookie / Origin / Referer`，绕过 MV3 跨站 `POST` 丢弃 `SameSite=Lax` Cookie 的限制；
  - 自动捕获并续期 `x-syno-token`、`pan-auth`（72h）及短效 `xtoken`（60s）；
  - 自动适配群晖 `5000 -> 5001` 端口重定向，并在迅雷网页端修改保存目录新建任务时自动同步最新目录。
- **一键连接诊断 & 调试日志**：内置「诊断」按钮一键检查群晖登录态、Cookie、`pan-auth`、`xtoken` 与接口连通性。

## 安装步骤（Edge / Chrome）

1. 克隆本仓库或点击右上角 `Code -> Download ZIP` 解压到本地目录：
   ```bash
   git clone https://github.com/usherzhao/synology-xunlei-extension.git
   ```
2. 打开浏览器扩展管理页面：
   - Microsoft Edge：`edge://extensions/`
   - Google Chrome：`chrome://extensions/`
3. 开启 **「开发人员模式」**。
4. 点击 **「加载解压缩的扩展」**，选择解压后的项目文件夹。
5. 建议将扩展图标固定到浏览器工具栏，方便查看状态与调整过滤阈值。

## 首次配置（30 秒完成）

1. 点扩展图标 -> 切换到 **「设置」**，将 **群晖 DSM 地址** 改为你的群晖内网地址（例如 `http://192.168.1.100:5000` 或 `https://192.168.1.100:5001`），点击 **「保存设置」**。
2. 点击扩展右上角 **「登录群晖」** 登录你的 DSM（建议勾选 **「保持我的登录状态」**），并从 DSM 桌面打开一次迅雷套件，**手动随便新建一次下载任务**——扩展会自动捕获并保存你的设备 `space`、默认下载目录 ID（`parent_folder_id`）及路径（`parent_folder_path`），无需手动抓包填写。
3. 点扩展状态栏的 **「诊断」**，看到提示 **「接口连通且鉴权通过，可正常推送下载」** 后即可开始一键推送！

## 目录结构

```text
synology-xunlei-extension/
├── manifest.json     # Manifest V3 扩展配置
├── background.js     # 群晖迅雷 API 对接、Cookie/DNR 注入、登录态自动续期与磁力解析
├── content.js        # 网页磁力点击拦截、Shadow DOM 状态提示与子文件选择弹窗
├── popup.html        # 扩展工具栏弹窗页面
├── popup.css         # 弹窗样式
├── popup.js          # 弹窗交互、连接诊断与配置同步
└── icons/            # 扩展图标（16 / 48 / 128）
```

## 常见问题

- **诊断提示「群晖 DSM 未登录」或返回 `HTTP 401`**：说明浏览器当前未持有群晖有效会话 Cookie（`id`）。点击扩展右上角「登录群晖」打开 DSM 首页重新登录即可（建议勾选「保持我的登录状态」）。
- **使用 HTTPS（5001 端口）提示无法连接**：重启浏览器后，请先访问一次群晖 HTTPS 地址放行自签名证书；内网使用推荐直接配置 HTTP `5000` 端口更省心。
- **如何更换默认保存目录**：在群晖迅雷网页端切换到新目录并手动建一次任务，扩展会自动捕获并更新默认保存目录；也可以在扩展「设置」页手动修改。

## 开源协议

本项目基于 [MIT License](LICENSE) 开源。
