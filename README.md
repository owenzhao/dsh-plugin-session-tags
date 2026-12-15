# @owenzhao_is_here/dsh-session-tags

[简体中文](./README.zh.md) | English

> [DSH Plugins](https://owenzhao.github.io/dsh-plugins/) · my DeepSeek Harness plugin collection

Coloured tags for DeepSeek Harness sessions.

![The session tag picker in DSH, with the five tags and automatic tagging](docs/screenshot.png)

*Real macOS app screenshot: the session tag picker for the current conversation.*

A tag is a **named** label, not a one-off colour: names and colours are defined
together in the settings, the session title is tinted by its tag, and the tag's
name shows on the row's hover card — a status vocabulary that follows you across
devices, not a stray swatch on one row.

- **Sidebar row menu → 标签** opens a picker; the chosen tag tints that session's
  sidebar title and shows its label on the row's hover card.
- The Session header carries a **tag button** of its own: the glyph wears the
  current tag's colour, and one tap opens the same picker — the sidebar is out of
  reach on a phone, so the header is where a tag gets changed mid-task.
- The same picker creates a tag on the spot: type a name, pick one of six colours
  or any custom colour, then **新建并应用** tags the session immediately.
- **Settings → Plugins → 会话标签** renames tags, recolours them (palette or
  custom), deletes them, or adds an empty one.
- Assignments and definitions persist to `<DSH_HOME>/state/session-tags.json`;
  when the host route is unreachable the browser falls back to `localStorage`.
- Every window and device follows the host's event stream, so a tag set on the
  phone shows up on the desktop without a reload.
- Tags can also be **decided by rules**: after every turn the plugin re-decides
  the tag from the session's own state — see *Automatic tagging* below.

A tag colour is either a palette name (`green`, `amber`, `red`, `blue`, `purple`,
`gray` — theme tokens, so light/dark follow the app) or an explicit `#rrggbb`.

## Automatic tagging

Rather than picking a tag every time, let the rules decide:

## Deciding with a model

The rules know words; the model reads sentences. By default the plugin asks
DeepSeek Flash (`deepseek-flash`, reasoning off): after every turn it reads the
agent's last answer, together with the facts the log already states (goal
phase, checklist progress, whether the last tool call failed, whether a
scheduled check was set up), and asks for one `{"state":"…","reason":"…"}`.

- The model may only answer with the tag ids you have; a tag you deleted is
  never picked.
- When the model is unreachable (not signed in, no route, timeout) the rules
  take over and the tag still lands.
- Every decision keeps its reason in the stored state for diagnostics; the
  hover card shows only the tag itself.
- **Settings → Plugins → 会话标签** can change the route, the model and the
  reasoning effort, and can turn the model off entirely.

The table below is what the **rules** use — they are also the fallback whenever
the model cannot be reached:

- The tag is re-decided at every turn boundary (`turn/start` / `turn/end`), so
  it changes once per turn and never flickers while the work is running.
- The rules read the session's own log only — pure rules, no model call, no
  tokens, no network:

  | Situation | Tag |
  |---|---|
  | the goal is marked complete | 已完成 |
  | this turn's checklist is fully ticked off | 已完成 |
  | the last reply says the work is finished, or a check passed | 已完成 |
  | the goal is blocked, or the turn ended on an error / its last tool call failed | 待修复 |
  | the last reply says the agent could not get it done | 待修复 |
  | the session is working right now | 进行中 |
  | the turn ended with the goal unfinished (it is waiting for you) | 待处理 |
  | the turn was interrupted or cancelled | 待处理 |
  | the last reply says a test is still owed, or a build is ready to test | 等待测试 |
  | this turn handed the verification to a scheduled run | 等待测试 |
  | nothing in the log says otherwise | 进行中 |

- An automatic decision **always overwrites** a manual tag: the next turn
  boundary decides again.
- The rules recognize the five built-in tag ids (`done`, `testing`, `progress`,
  `blocked`, `later`). Renaming a label is fine; a tag you create yourself is
  manual only.
- **Settings → Plugins → 会话标签** has an *Automatic tagging* switch that
  turns the whole thing off and leaves the plugin manual-only.

A manual pick still applies at once — it is simply rewritten by the rules at
the next turn boundary.

## Seats used

| Seat | Purpose |
|---|---|
| `sidebar.workspaces.session.menu.item` | the `标签` row in a session's `...` menu |
| `conversation.session.header.utilities` | the header's tag button |
| `shell.overlay` | the picker dialog |
| `sidebar.session.row.hover` | the tag chip on the hover card |
| `settings.plugins.tab` | tag definitions |

The header's own `…` menu (Copy Session as Markdown / Download session log /
Feedback) is shipped by DSH and has no extension seat: adding an item there means
taking the cell over and re-implementing those three actions inside the plugin.
The plugin leaves that cell alone and puts its tag button beside it instead.

The title colour is a generated stylesheet rule keyed on the row's own
`data-row-key="session:<id>"` attribute; unmounting the plugin removes it and the
shipped colours return.

## Host route

```
GET  /session-tags                                          → { tags, assignments, sources, auto }
POST /session-tags { action: 'assign' }                     → snapshot
POST /session-tags { action: 'createAndAssign', sessionId, tag } → snapshot
POST /session-tags { action: 'tags', tags }                 → snapshot
POST /session-tags { action: 'auto', enabled }              → snapshot
GET  /session-tags/models                              → the providers, models and reasoning efforts on offer
GET  /session-tags/events                                   → that snapshot as a text/event-stream,
                                                              pushed again after every mutation
```

The stream is what keeps windows and devices together: each accepted mutation is
written to every open stream. A page holds that stream only while it is visible —
hiding it closes the connection, showing it opens a new one, and the first frame
of a new stream is the current snapshot. So a sleeping phone or a hidden window
keeps nothing alive, and coming back is the catch-up. A client that cannot
establish a stream at all pulls `/session-tags` on the next reconnect attempt, so
a stripped stream degrades to slow polling instead of a stale page.

## Install

Desktop: **Plugins** → Install, then enter the package name
`@owenzhao_is_here/dsh-session-tags`. On the web profile:

```sh
dsh plugin --profile web add @owenzhao_is_here/dsh-session-tags@0.4.2
```

While developing, point it at a local directory:

```sh
plugin_manager install_bundle → /absolute/path/to/dsh-plugin-session-tags
```
