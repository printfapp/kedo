# Changelog

## 0.3.1

- A clearer top bar, with each name shown once. The kedo menu, left of the tabs, opens recent files, New workspace… and Open…. The open tab's ▾ has what belongs to its workspace: Save a copy…, Show in Finder and Close workspace.
- The project's name is now a button at the start of the top bar, with or without the sidebar. Its menu switches projects and has Rename…, Import / Export…, New project… and Delete project…. Import / Export no longer takes room in the bar.

## 0.3.0

- Dark mode: kedo follows your system's setting, or choose Light or Dark in Settings › Appearance.
- A new .kedo file opens straight on its first project, named after the file. Importing a plan as a new project replaces that project while it's still empty.
- The New task, Import / Export and Settings dialogs can be moved by dragging their title. Double-click the title to put one back.
- The keyboard hints at the bottom of the Gantt and Calendar are shorter: each key has an icon, and hovering it says what it does.
- Narrow windows: the top bar no longer runs into itself. The logo drops its name, the workspace and project names make room, and pinned trackers that don't fit are hidden.
- Trackers: a tracker's page has a way back to Trackers, its form has Cancel (and Esc), and deleting a tracker returns to Trackers. The amount field is now called Unit.
- Fixes: pressing N right after closing the New task dialog with Esc opens it again.

## 0.2.0

- Your plans are now .kedo files: one file holds a workspace's projects, people, tags and trackers, and is saved as you type. Open several side by side in tabs (⌘T, ⌘1…9), and double-click a .kedo file to open it.
- Tracking: log things like feeds, water or medicine with one tap, from the top bar, the Track box (L) or the Calendar, with amounts, choices and notes; timers for things that take a while. Each tracker has its own page with daily counts, an hour-by-hour view and CSV export. Start from a ready-made set (Health, Habits, Baby) or make your own.
- Planned amounts: give a task an amount (e.g. 200 ml), record what actually happened when you tick it done, and see counts and amounts in Reports.
- Tags in the sidebar filter every view, and can be recoloured, renamed, merged and deleted there.
- The `kedo` command line tool and MCP server now come with the app: Settings › Command line installs it. It works on .kedo files, and the app, the command and assistants such as Claude can change the same file at the same time.
- Easier editing: Enter or F2 renames, A adds a task below, Shift+A adds a linked one; deleting or dropping a task inside a chain asks what to do and can remember your answer (Settings › Editing). Right-click a task to show it in the Calendar or the Gantt, or link the selected tasks in order.
- Timeline: drag empty space to pan, right button + wheel to zoom, and a map of the whole plan in the corner.
- Fixes: durations such as "1h 20m" are read correctly, and routines that start the evening before count in reports and the calendar.

## 0.1.2

- First release: plan projects to the minute with a Gantt chart, a calendar (day, week, month, split by person), a network diagram and time reports by tag and person.
- Routines (every day, weekdays, every few days) with checklists, optional tasks, several people per task, and time tracking with a timer or by hand.
- Works offline on its own: the app keeps your data on this computer; it can also connect to a shared kedo server.
- Import and export as YAML, JSON, CSV and calendar (ICS) files, and calendar links other apps can subscribe to.
- A command line tool and an MCP server, so assistants can read and change your plans.
- In-app updates.
