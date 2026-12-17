# Clawd mascot for Claude Code

Claude Code's pixel mascot, living in a strip just above the prompt box:

- **Idle:** its own idle animation (it turns, winks, sets down a laptop and types).
- **While Claude works:** green Matrix rain behind it, red lightning from above with an ERROR glitch on each strike, and the mascot typing with glowing eyes.
- **Usage:** a 5-hour usage bar and a weekly usage bar (the weekly one folds away in a narrow window).
- **Usage details:** the pixel ^ button opens a box with your 5-hour and weekly usage (and when they reset) and a pie chart of what fills the context window.
- **Task page:** two pixel arrows beside the usage box switch it to a page with the task name, a progress bar with its percentage, the steps and what is running right now. It follows Claude's task plan, so the percentage is completed steps out of total steps.
- **Hide / show:** click the pixel door and the mascot walks out through it, then naps where the door was. Hover over it to wake it; click it (or type `/mascot`) to bring it back.

## Install

At the prompt of a terminal session:

```
/plugin install clawd-mascot --marketplace Guangzhen-06/clawd-mascot
```

Answer `y` to add the marketplace, then pick a scope (user is first).

From a shell:

```
claude plugin install clawd-mascot --marketplace Guangzhen-06/clawd-mascot
```

In the desktop app, where `/plugin` does not run: click + next to the prompt box, then Plugins, Add marketplace with `Guangzhen-06/clawd-mascot`, then Add plugin.

Then start a new Claude Code session; the mascot appears above the prompt box.

## Needs

A recent Claude Code (2.1.330 or newer), since mods with function hooks are an early-access feature. The animated pictures show in the desktop app; a terminal shows a text mascot instead.

## Remove

```
claude plugin uninstall clawd-mascot
```
