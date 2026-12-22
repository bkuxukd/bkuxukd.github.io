# 旧版 logo 备份（2026-12-22）

这里保存的是换新版 logo 之前的原始文件，未做任何改动：

- `logo-header-80.png`：原先内联在 6 个页面 `#siteLogo` 里的 80×80 PNG
- `favicon.ico`：根目录旧 favicon
- `favicon-32.png`
- `apple-touch-icon.png`
- `icon-192.png`
- `icon-512.png`

如需换回旧版：
1. 把本目录下对应的 `favicon.ico`、`favicon-32.png`、`apple-touch-icon.png`、`icon-192.png`、`icon-512.png` 复制覆盖回去；
2. 把各 HTML 里 `#siteLogo` 的 `src` 换回 `logo-header-80.png` 的 base64（或直接改回旧提交版本）。