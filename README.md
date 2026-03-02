# Webeleon Claude Code Plugin Marketplace

A plugin marketplace for Claude Code, maintained by Webeleon.

## Register this marketplace

```
/plugin add-marketplace webeleon-marketplace <repo-url>
```

## Install a plugin

```
/plugin install plugin-name@webeleon-marketplace
```

## Directory structure

- `plugins/` — first-party plugins maintained by Webeleon
- `external_plugins/` — third-party community plugins
- `.claude-plugin/marketplace.json` — marketplace registry

## Contributing

1. Fork this repository
2. Add your plugin to `external_plugins/your-plugin-name/`
3. Register it in `.claude-plugin/marketplace.json` under the `plugins` array
4. Open a pull request
