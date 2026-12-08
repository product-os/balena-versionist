'use strict';

// Injected dependencies that already resolve (repo node_modules or NODE_PATH)
// must not be installed; missing ones are installed with --ignore-scripts.
// A fake `npm` on PATH records its arguments and simulates the install, so
// this test never touches the registry.

const fs = require('fs');
const os = require('os');
const path = require('path');
const m = require('mochainon');
const shelljs = require('shelljs');
const utils = require('../utils');

// Work outside this repository so its own node_modules cannot satisfy
// the lookups.
const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'bv-injected-deps-'));
const DEP_A = 'bv-test-injected-dep-a';
const DEP_B = 'bv-test-injected-dep-b';

const writePackage = (dir, name) => {
	shelljs.mkdir('-p', path.join(dir, name));
	fs.writeFileSync(
		path.join(dir, name, 'index.js'),
		`module.exports = '${name}';\n`,
	);
};

const FAKE_BIN = path.join(ROOT, 'bin');
shelljs.mkdir('-p', FAKE_BIN);
fs.writeFileSync(
	path.join(FAKE_BIN, 'npm'),
	[
		'#!/bin/sh',
		'echo "$@" >> "$FAKE_NPM_LOG"',
		'for arg in "$@"; do',
		'  case "$arg" in',
		'    install|-*) ;;',
		'    *) mkdir -p "node_modules/$arg" &&',
		'       echo "module.exports = \'$arg\';" > "node_modules/$arg/index.js" ;;',
		'  esac',
		'done',
		'',
	].join('\n'),
	{ mode: 0o755 },
);

const run = (name, nodePathPackages) => {
	const nodePath = path.join(ROOT, `${name}-node-path`);
	nodePathPackages.forEach((pkg) => writePackage(nodePath, pkg));

	const repo = path.join(ROOT, `${name}-repo`);
	shelljs.mkdir('-p', repo);
	shelljs.cd(repo);
	utils.createRepoYaml({ type: 'generic' });
	// A caller-provided config and dependency list next to repo.yml.
	// The config requires both dependencies when versionist loads it.
	fs.writeFileSync(
		'versionist.conf.js',
		[
			`require('${DEP_A}');`,
			`require('${DEP_B}');`,
			"module.exports = { updateVersion: 'update-version-file' };",
			'',
		].join('\n'),
	);
	fs.writeFileSync(
		'dependencies.yml',
		`- name: '${DEP_A}'\n- name: '${DEP_B}'\n`,
	);
	shelljs.exec('git init');
	shelljs.exec('touch VERSION');
	utils.createCommit('feat: implement x', {
		'Changelog-Entry': 'Implement x',
		'Change-Type': 'minor',
	});

	const npmLog = path.join(ROOT, `${name}-npm.log`);
	const result = utils.callBalenaVersionist(
		{},
		{
			env: {
				...process.env,
				PATH: `${FAKE_BIN}${path.delimiter}${process.env.PATH}`,
				NODE_PATH: nodePath,
				FAKE_NPM_LOG: npmLog,
			},
		},
	);
	m.chai.expect(result.code).to.equal(0);
	// versionist could load the config, so both dependencies resolved
	m.chai.expect(shelljs.cat('VERSION').stdout).to.equal('0.1.0');
	return fs.existsSync(npmLog)
		? fs.readFileSync(npmLog, 'utf8').trim().split('\n')
		: [];
};

try {
	// Everything resolves from NODE_PATH: npm is never called
	m.chai.expect(run('all-available', [DEP_A, DEP_B])).to.deep.equal([]);

	// Only the missing dependency is installed, without scripts
	m.chai
		.expect(run('one-missing', [DEP_A]))
		.to.deep.equal([`install --no-save --ignore-scripts ${DEP_B}`]);
} finally {
	shelljs.cd(os.tmpdir());
	shelljs.rm('-rf', ROOT);
}
