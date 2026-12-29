# Vikunja Connect

View tasks from your Vikunja server inside Obsidian notes on desktop and Android. The plugin uses Vikunja API v2 and never modifies tasks.

The interface follows the Obsidian language on each device: Russian for Russian locales, English otherwise. Project, column, and task names appear exactly as they do in Vikunja.

## Install with BRAT

Install and enable BRAT under **Community plugins**. In BRAT settings, select **Add beta plugin**, enter `https://github.com/kovtunos/obsidian-vikunja-connect`, and install the latest release. Enable Vikunja Connect under **Community plugins**, then [connect to your server](#connect-to-vikunja). BRAT can install future updates.

## Show tasks in a note

Add a fenced `vikunja` block in your note:

````markdown
```vikunja
project: DEMO
```
````

Use a project code, not a numeric ID. Codes are case-insensitive, surrounding spaces are ignored, and duplicates are not allowed. The default columns are `Doing`, `Review`, and `To-Do`. The `To-Do` list starts collapsed and shows the task count. Use **Expand** or **Collapse** to toggle it. Each project keeps its own expanded state across refreshes and tab switches while the block is open.

To choose different columns or change their order, use their exact names from Vikunja:

````markdown
```vikunja
project: LAB
columns: [To-Do, Doing, Review]
```
````

To show several projects as tabs, supply a nonempty list of codes. The same column selection applies to every tab:

````markdown
```vikunja
project: [DEMO, TEAM, APP, LAB, DOCS]
columns: [Doing, Review, To-Do]
```
````

Tabs follow the listed order, with the first project selected. A single project has no tab bar, even when supplied as a one-item list. Each tab shows the project code, with the full name in its tooltip. On desktop and mobile, tabs scroll horizontally in one row. Use the Left and Right arrow keys, Home, or End to navigate.

A project with one Kanban view uses it automatically. If there are multiple Kanban views, the plugin lists their names and IDs rather than guessing. Selecting a specific view is not supported yet.

In Reading view and Live Preview, tasks appear in column order and retain their card order within each column. The title and code link to the task in Vikunja, not to a local note. Due dates use the local time zone. A task is overdue if its due date is before today. Missing columns show a warning; existing columns with no tasks show **No tasks**.

## Connect to Vikunja

Choose one connection source in the plugin settings:

- **Manual:** enter the final server URL without `/api/v2`, plus an API token.
- **From file** (desktop only): enter an absolute path or a path starting with `~/` to a text file containing:

```dotenv
VIKUNJA_URL=https://tasks.example.com
VIKUNJA_TOKEN=your-token
```

The file may contain blank lines, whole-line comments, an optional `export` prefix, and quoted values. Variables are not expanded and shell commands never run. If the file cannot be used, the plugin does not fall back to manual credentials.

Grant the token read access to projects, views, columns, and tasks. Use the final HTTPS URL for remote servers. On desktop, the plugin validates TLS certificates and does not follow HTTP redirects. On Android it uses Obsidian’s native `requestUrl`, which is not subject to browser CORS restrictions. Obsidian handles certificates and redirects there. Error messages do not expose tokens or URLs containing credentials.

**Manual tokens are stored as plain text** in `.obsidian/plugins/vikunja-connect/data.json` (or the equivalent path in a custom configuration folder). To keep credentials outside a synced vault on desktop, use an external file with permissions `600`. Saving in file mode keeps only the path and clears the manual URL and token. Notes cannot specify credentials or a credential file path.

**Test connection** checks access to the project list without saving changes. Opening a task block also checks access to the board and tasks. Select **Save** to apply the settings.

### Android

Mobile support was introduced in 0.2.0. The plugin uses Obsidian’s native HTTP API without loading Node.js modules. Existing `vikunja` blocks work unchanged.

Install through BRAT on the phone, or sync the plugin files to your mobile configuration folder (for example, `.obsidian-mobile/plugins/vikunja-connect/`), restart Obsidian, and enable the plugin. Enter the server URL and API token manually, select **Test connection**, then **Save**. Open a note with a task block and select **Refresh**.

Android cannot use the desktop credentials file. Installing the plugin does not transfer a token. Once entered, the token is stored unencrypted in the mobile configuration’s `data.json`. Check whether that folder is synced and use a separate read-only token. Separate desktop and mobile configuration folders keep the two connections independent.

## Refresh behavior

Opening a block loads every listed project, using fresh in-memory results when available. Visible blocks refresh all their projects every 60 seconds by default. You can change the interval in settings. **Refresh** reloads every project in the block, not just the active tab. Concurrent requests for the same data are shared.

The active tab shows its own tasks, last update time, and errors. If one project fails, the others can still load. A failed refresh keeps that project’s last successful result and displays a warning and timestamp. Task data is never written to disk. Changing connection settings clears the cache. Closing a block or disabling the plugin stops its timers.

The plugin sends only GET requests, with a 15-second timeout per request. On Android, the plugin stops waiting after the timeout, but Obsidian’s native API may continue the download. The 16 MiB response limit is enforced during download on desktop and after native buffering on Android.

## Build and install manually

Development requires Node.js 22 or later:

```sh
npm ci
npm run check
```

`npm run check` type-checks the code, runs API, connection, cache, rendering, and lifecycle tests, then builds `main.js`. Tests that use a mock Obsidian API do not replace testing inside Obsidian.

Copy `main.js`, `manifest.json`, and `styles.css` into `<vault>/.obsidian/plugins/vikunja-connect/` and enable the plugin under **Community plugins**. To update manually, replace those three files and reload the plugin. Keep your existing `data.json`.

## API compatibility

Version 0.1.1 was tested with Vikunja 2.8.0 on November 7, 2026. Migrating to API v2 did not require changes to connection settings or YAML blocks. The plugin no longer calls API v1.

Project, view, and column lists are read from `items`, using `total` and `total_pages` for pagination. Kanban tasks come from `/api/v2/projects/{project}/views/{view}/buckets/tasks`. The plugin reads pages until each column’s task `count` is reached, rather than treating `total` (the number of columns) as the task count. Server-side page-size limits do not truncate the list.
