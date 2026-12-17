# DSH 本机截图 · Composer Capture

在 macOS 上从 DeepSeek Harness 输入框启动区域或窗口截图；选中的 PNG 会加入当前草稿，插件也会尝试复制到系统剪贴板。插件不主动上传或发送截图。

## 安装

```sh
dsh plugin --profile web add github:liuaaaddxiaoer/dsh-composer-capture
```

安装后重启 DeepSeek Harness。使用其他配置时，将 `web` 换成对应配置名。

## 使用与权限

- 在输入框的截图菜单中选「选择区域」或「选择窗口」。系统截图需要 macOS 的屏幕录制权限；发起菜单截图时会先弹出本机确认。
- 插件加载后会尝试注册 `Command+Shift+S`，有可编辑的本机 DSH 输入框时可启动区域选择。若快捷键被占用，仍可使用输入框菜单。
- 仅支持 macOS 本机 DSH；快捷键辅助程序来自仓库中的 `global-hotkey.c`。未承诺远程访问、Windows 或 Linux 支持。

## 开发

运行 `node --test *.test.mjs` 执行模拟测试。原生辅助程序无需在安装时编译；要自行构建，可在 macOS 上运行 `clang -arch arm64 -arch x86_64 -O2 -framework Carbon global-hotkey.c -o global-hotkey`。
