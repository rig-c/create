# Composed direction with wind

These synthetic inputs declare a 4-second source idle and a separate 6-second
physics-only `wind` clip. The composition records a 12-second take, three
character idle plays and two wind plays. The scene repeats its 4-second
foreground track three times.

```sh
bun scripts/generate-composed-direction-fixture.ts --wind --check
```

Use `--wind --write-inputs` to regenerate the authored input inventory.
