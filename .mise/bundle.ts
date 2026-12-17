import solidTransformPlugin from '@opentui/solid/bun-plugin';

const usage = 'Usage: bun .mise/bundle.ts <package-dir> <outdir> [--sourcemap]';
const [pkg, outdir, ...flags] = Bun.argv.slice(2);

if (!pkg || !outdir) throw new Error(usage);

for (const file of ['index.ts', 'tui.ts', 'tui.tsx', 'worker.ts']) {
  const entry = `${pkg}/src/${file}`;

  if (!(await Bun.file(entry).exists())) continue;
  const result = await Bun.build({
    entrypoints: [entry],
    outdir,
    target: 'bun',
    sourcemap: flags.includes('--sourcemap') ? 'inline' : 'none',
    external: ['@opencode/plugin', '@opencode/plugin/*', 'solid-js', 'solid-js/*', '@opentui/*'],
    plugins: [solidTransformPlugin],
  });

  if (!result.success) {
    for (const log of result.logs) process.stderr.write(`${log}\n`);
    process.exit(1);
  }
}

// The desktop app loads `gui-experimental.cjs`, one CommonJS file that its
// Vite preset builds with Solid's DOM transform. Packages that still ship the
// legacy SolidJS GUI part build it here; the Psychoscript GUI part below is
// the replacement.
const gui = `${pkg}/src/gui.tsx`;

if (await Bun.file(gui).exists()) {
  const { resolve } = await import('node:path');
  const build = Bun.spawnSync(
    ['node', 'node_modules/vite/bin/vite.js', 'build', '--config', '.mise/vite.gui.config.mjs'],
    {
      env: {
        ...process.env,
        GUI_ENTRY: resolve(gui),
        GUI_OUT: resolve(outdir, 'gui-experimental.cjs'),
        ...(flags.includes('--sourcemap') ? { GUI_SOURCEMAP: '1' } : {}),
      },
      stdout: 'inherit',
      stderr: 'inherit',
    },
  );

  if (build.exitCode !== 0) process.exit(build.exitCode ?? 1);
}

// OpenCode Desktop (Rune) loads the GUI part as a Psychoscript plugin folder:
// a plugin.toml plus plain CommonJS sources. The view models live in
// TypeScript and bundle into the folder as CommonJS, so the folder itself
// needs no build step at the host. The folder ships through the package
// `files` and the `./gui-experimental` export; copying it into the output
// directory makes local installs work, where plugin.toml sits at the
// directory root.
const guiToml = `${pkg}/gui/plugin.toml`;

// The Psychoscript host has no Node builtins and no `Proxy`: a `node:` require
// in the bundle fails the whole load, and a Proxy stub fails at load too. The
// view model never calls the builtins — the server-only modules the bundler
// keeps stay inert — so an empty stub keeps the load alive; any call from dead
// code fails loudly at the call site instead. `node:module` is Bun runtime's
// own import for the CJS interop; stubbing it emits a hoisted call that runs
// before its definition, so the filter leaves it alone.
const nodeStubPlugin = {
  name: 'node-stub',
  setup(build) {
    build.onResolve({ filter: /^node:(?!module$)/ }, (args) => ({
      path: args.path,
      namespace: 'node-stub',
    }));
    build.onLoad({ filter: /.*/, namespace: 'node-stub' }, (args) => ({
      contents: `// ${args.path}: stubbed out of the GUI bundle; the view model never calls it.
module.exports = {};`,
      loader: 'js',
    }));
  },
};

if (await Bun.file(guiToml).exists()) {
  for (const [entry, name] of [
    ['gui-pill', 'pill'],
    ['gui-views', 'views'],
  ]) {
    if (!(await Bun.file(`${pkg}/src/${entry}.ts`).exists())) continue;
    const bundle = await Bun.build({
      entrypoints: [`${pkg}/src/${entry}.ts`],
      outdir: `${pkg}/gui`,
      target: 'node',
      format: 'cjs',
      naming: `${name}.js`,
      plugins: [nodeStubPlugin],
    });

    if (!bundle.success) {
      for (const log of bundle.logs) process.stderr.write(`${log}\n`);
      process.exit(1);
    }
  }

  const packageJson = await Bun.file(`${pkg}/package.json`).json();
  const toml = (await Bun.file(guiToml).text()).replace(
    /^version = ".*"$/m,
    `version = "${packageJson.version}"`,
  );

  await Bun.write(guiToml, toml);
  // The folder ships whole: plugin.toml, the window half, and every module
  // and bundle the host loads from it.
  const { readdir } = await import('node:fs/promises');

  for (const file of await readdir(`${pkg}/gui`)) {
    await Bun.write(`${outdir}/${file}`, await Bun.file(`${pkg}/gui/${file}`));
  }
}
