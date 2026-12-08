const fs = require('fs').promises;
const { promisify } = require('util');
const execAsync = promisify(require('child_process').exec);
const execFileAsync = promisify(require('child_process').execFile);
const { join } = require('path');
const YAML = require('js-yaml');
const parseGithubURL = require('parse-github-url');
const configOverrides = require('./repo-type-mappings');
const remapTypes = require('./remap.js');
let LOG_LEVEL = 'verbose';
// Use 'cjs' to identify the config as CommonJS when running for an ES6 module
const CONFIG_FILENAME = 'versionist.tmp.cjs';

const log = (...l) => {
	if (LOG_LEVEL !== 'silent') {
		console.error(...l);
	}
};

const normaliseConfigType = (type) => {
	return type.replace(/\s/g, '-');
};

const extractUpstreamInfo = (upstream) => {
	if (Array.isArray(upstream)) {
		return upstream.flatMap(extractUpstreamInfo);
	}
	if (!upstream.url) {
		throw new Error('Upstream must specify an url');
	}
	const parseResult = parseGithubURL(upstream.url);
	return [
		{
			pattern: upstream.repo,
			owner: parseResult.owner,
			repo: parseResult.name,
			ref: parseResult.branch,
		},
	];
};

const installConfigDependencies = (path) => {
	return fs
		.access(join(path, 'versionist.conf.js'))
		.then(() => {
			log('Installing dev dependencies');
			return execAsync(`npm install --only=dev`, { cwd: path }).then(
				() => false,
			);
		})
		.catch(() => {
			// If no configuration file is found nothing needs to be done
			return false;
		});
};

// The temp config is written to `path` and `require`d by versionist, so a
// dependency is usable if it resolves from there. `require.resolve` with
// `paths` searches `path`'s node_modules chain plus `Module.globalPaths`,
// which includes NODE_PATH, matching what the config's own `require` sees.
const isResolvable = (name, path) => {
	try {
		require.resolve(name, { paths: [path] });
		return true;
	} catch {
		return false;
	}
};

const installInjectedDependencies = async (dependencies, path) => {
	if (!Array.isArray(dependencies) || dependencies.length === 0) {
		log('No injected dependencies');
		return;
	}
	const names = dependencies.map((dep) => dep.name);
	const missing = names.filter((name) => !isResolvable(name, path));
	const found = names.filter((name) => !missing.includes(name));
	if (found.length > 0) {
		log(`Injected dependencies already available: ${found.join(' ')}`);
	}
	if (missing.length > 0) {
		log(`Installing injected dependencies: ${missing.join(' ')}`);
		await execFileAsync(
			'npm',
			['install', '--no-save', '--ignore-scripts', ...missing],
			{ cwd: path },
		);
	}
};

const injectConfig = (path) => {
	return fs.readFile(join(path, 'repo.yml'), 'utf8').then((configFile) => {
		const config = YAML.load(configFile);
		if (!config.type) {
			// Throw error here, will be caught and proceed with installConfigDependencies
			throw new Error('No repo.type');
		}
		const normalisedType = remapTypes(normaliseConfigType(config.type));
		log(`Versioning for type: ${normalisedType}`);
		if (configOverrides[normalisedType]) {
			if (config.upstream) {
				config.upstream = extractUpstreamInfo(config.upstream);
			}
			return Promise.resolve(
				configOverrides[normalisedType].getConfig(config, path),
			)
				.then(async (result) => {
					await installInjectedDependencies(result.dependencies, path);
					return result;
				})
				.then((result) => {
					log('Writing temp configuration');
					return fs.writeFile(
						join(path, CONFIG_FILENAME),
						result.configuration,
					);
				})
				.then(() => {
					return true;
				});
		}
		log('repo.yml: type does not match a declared preset');
		return false;
	});
};

module.exports.runBalenaVersionist = (path, options = {}) => {
	if (options.silent) {
		LOG_LEVEL = 'silent';
	}
	log('Checking configuration');
	return fs
		.access(join(path, 'repo.yml'))
		.then(() => {
			return injectConfig(path);
		})
		.catch((err) => {
			if (err.code === 'ENOENT' || err.message === 'No repo.type') {
				log('No override available');
				return installConfigDependencies(path);
			}
			log(err);
			throw err;
		})
		.then((injectedConfig) => {
			const extraOpts = buildVersionistOptions(options);
			let config = '';
			if (injectedConfig) {
				config += `--config=${CONFIG_FILENAME}`;
			}
			log('Versioning');
			return execAsync(`versionist ${config} ${extraOpts}`, { cwd: path })
				.then((stdout, stderr) => {
					logInDebug(`stdout: ${stdout}`);
					logInDebug(`stderr: ${stderr}`);
					return execAsync(`versionist ${config} get version`, {
						cwd: path,
					});
				})
				.then(({ stdout }) => {
					log('Built version', stdout);
					return stdout.trim();
				})
				.finally(() => {
					if (injectedConfig) {
						log('Deleting temp configuration');
						return fs.unlink(join(path, CONFIG_FILENAME));
					}
				});
		});
};

const buildVersionistOptions = (options) => {
	let config = '';
	if (options.version) {
		config += `set ${options.version}`;
	}
	if (options.title) {
		config += `-t ${JSON.stringify(options.title)}`;
	}
	return config;
};

const logInDebug = (message) => {
	if (process.env.DEBUG) {
		console.log(message);
	}
};
