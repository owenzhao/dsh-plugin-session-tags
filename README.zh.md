# @owenzhao_is_here/dsh-session-tags

简体中文 | [English](./README.md)

> [DSH 插件总览](https://owenzhao.github.io/dsh-plugins/) · 我的 DeepSeek Harness 插件合集

给 DeepSeek Harness 的会话打彩色标签。

![DSH 会话标签选择器：五个内置标签与自动判定](docs/screenshot.png)

*macOS 真机截图：当前会话的标签选择器。*

标签是**有名字的一套**：名字和颜色在设置里统一定义，会话标题按标签染色，悬停时显示标签名——不是随手给一条会话涂个颜色，而是一套能跨设备同步的状态标记。

- 侧栏会话行的 `...` 菜单里点 **「标签」**：选中后该会话标题变色，鼠标停在会话上时悬浮卡片显示标签名。
- 会话顶栏右侧多了一个**标签按钮**：图标带着当前标签的颜色，点一下就是同一个标签选择器。手机上侧栏够不着，顶栏这一下就能改标签。
- 选择框里可以直接新建标签：输入文字 + 选六种预设颜色或任意自定义颜色，点「新建并应用」当场打上。
- **设置 → 插件 → 会话标签** 里可以改文字、改颜色（预设或自定义）、删除、新增空白标签。
- 定义与分配保存在 `<DSH_HOME>/state/session-tags.json`；宿主路由不可达时退回 `localStorage`。
- 所有窗口和设备都跟随宿主的事件流：手机上打的标签，桌面不用重启就能看到。
- 标签也可以**交给规则自己判**：每轮对话结束后按会话当前的状态自动改，见下面的「自动判定」。

颜色可以取预设名（`green`、`amber`、`red`、`blue`、`purple`、`gray`，都是主题 token，跟随深浅色），
也可以是显式的 `#rrggbb`。

## 自动判定

不想每次都手动挑，就让规则自己判：

## 模型判定

规则认词，模型读句子。默认用 DeepSeek Flash（`deepseek-flash`，思考关掉）：
每轮对话结束后读一遍「助手最后一条回复」，连同日志里已经确定的事实（目标状态、清单进度、最后一个工具调用、有没有挂定时验收），让模型只回一句 `{"state":"…","reason":"…"}`。

- 模型只从你现有的标签 id 里选，删掉的标签它也不会选。
- 模型不可用（没登录、没有可用线路、超时）时自动退回规则判定，标签照常落地。
- 每次判定的理由会记在状态里供排查；悬停卡片只显示标签本身，不再展示理由。
- **设置 → 插件 → 会话标签** 里可以改线路、模型和思考档位，也可以整个关掉模型判定。

下面这张表是**规则判定**用的（也是模型不可用时的兜底）：

- 每轮对话结束时（`turn/start` / `turn/end`）重判一次，一轮只改一次，不会一边干活一边乱跳。
- 判据只看会话自己的日志，纯规则，不调模型、不花 token、不联网：

  | 情况 | 标签 |
  |---|---|
  | 目标标记为完成 | 已完成 |
  | 这一轮的清单全部勾完 | 已完成 |
  | 最后一条回复里明说做完了、或者验证/测试通过 | 已完成 |
  | 目标阻塞，或这一轮以报错结束、最后一个工具调用失败 | 待修复 |
  | 最后一条回复里说自己搞不定 | 待修复 |
  | 会话正在跑 | 进行中 |
  | 一轮结束但目标还没完成（在等你继续） | 待处理 |
  | 这一轮被中断或取消 | 待处理 |
  | 最后一条回复里说还有东西没测、或者已经可以测 | 等待测试 |
  | 这一轮挂了个定时检查/验收，结果还没出来 | 等待测试 |
  | 判断不了 | 进行中 |

- 自动判定的结果**总是覆盖**手动标签：下一轮结束时按规则重判。
- 规则认得的是内置五个标签的 id（`done`、`testing`、`progress`、`blocked`、`later`）。改名字没问题；
  自己新建的标签只能手动打。
- **设置 → 插件 → 会话标签** 里的「自动判定」开关能整体关掉，关掉后回到纯手动。

手动打的标签依然当场生效，只是下一轮结束时会被规则改写——这就是「自动总是覆盖手动」。

## 用到的座位

| 座位 | 用途 |
|---|---|
| `sidebar.workspaces.session.menu.item` | 会话行 `...` 菜单里的「标签」 |
| `conversation.session.header.utilities` | 顶栏的标签按钮 |
| `shell.overlay` | 选择框 |
| `sidebar.session.row.hover` | 悬浮卡片上的标签 |
| `settings.plugins.tab` | 标签定义 |

顶栏那个「…」下拉菜单（复制会话为 Markdown / 下载 Session 日志 / 反馈）是 DSH 自带的，
没有留扩展位：想往里加一项就得整格接管它，再把那三项功能在插件里重写一遍。
所以顶栏用的是自己的标签按钮——不碰自带功能，也比「…」少点一次。

标题颜色没有现成座位，所以是按行自己的 `data-row-key="session:<id>"` 生成一条样式规则；
插件卸载时规则移除，标题恢复原色。

## 宿主路由

```
GET  /session-tags                                              → { tags, assignments, sources, auto }
POST /session-tags { action: 'assign' }                         → 快照
POST /session-tags { action: 'createAndAssign', sessionId, tag } → 快照
POST /session-tags { action: 'tags', tags }                     → 快照
POST /session-tags { action: 'auto', enabled }                  → 快照
GET  /session-tags/models                                   → 可用的线路、模型和思考档位
GET  /session-tags/events                                       → 同一份快照的 text/event-stream，
                                                                 之后每次写入都再推一遍
```

事件流负责让窗口之间、设备之间保持一致：任何一次成功的写入都会推给所有打开的流。
页面只在可见时挂着这条流——隐藏就断开，再显示时重新连上，而新连上的第一帧就是当前快照。
所以息屏的手机、切到后台的窗口不会一直占着连接，重新打开本身就是一次同步。建立不起流时
客户端会在下次重连时再拉一次 `/session-tags`，所以流被拒绝或被代理掐掉时退化成慢轮询，
不会停在旧状态。

## 安装

桌面版：**插件** → 安装，填包名 `@owenzhao_is_here/dsh-session-tags`。网页版：

```sh
dsh plugin --profile web add @owenzhao_is_here/dsh-session-tags@0.4.2
```

开发时指向本地目录：

```sh
plugin_manager install_bundle → /absolute/path/to/dsh-plugin-session-tags
```
