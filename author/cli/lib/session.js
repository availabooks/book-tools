const fs = require("fs");
const os = require("os");
const path = require("path");

// The CLI's stand-in for VS Code's SecretStorage + globalState: one JSON file,
// readable only by this user. A file rather than the OS keychain because a
// keychain can pop up an "allow access?" dialog, which an agent can't answer.
// The extension keeps its own session, so signing in to one doesn't sign in
// the other.

function configDir() {
  if (process.env.AVAILABOOKS_CONFIG_DIR) {
    return process.env.AVAILABOOKS_CONFIG_DIR;
  }
  const base = process.env.XDG_CONFIG_HOME || path.join(os.homedir(), ".config");
  return path.join(base, "availabooks");
}

function sessionFile() {
  return path.join(configDir(), "session.json");
}

function load() {
  try {
    const data = JSON.parse(fs.readFileSync(sessionFile(), "utf8"));
    return { secrets: data.secrets || {}, state: data.state || {} };
  } catch {
    return { secrets: {}, state: {} };
  }
}

function save(data) {
  fs.mkdirSync(configDir(), { recursive: true, mode: 0o700 });
  const file = sessionFile();
  const temp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temp, JSON.stringify(data, null, 2), { mode: 0o600 });
  fs.renameSync(temp, file);
}

/** Re-reads the file on every call, so a background `login --no-wait` is seen right away. */
function update(section, key, value) {
  const data = load();
  if (value === undefined) {
    delete data[section][key];
  } else {
    data[section][key] = value;
  }
  save(data);
}

const secrets = {
  async get(key) {
    return load().secrets[key];
  },
  async store(key, value) {
    update("secrets", key, value);
  },
  async delete(key) {
    update("secrets", key, undefined);
  },
};

const state = {
  get(key) {
    return load().state[key];
  },
  async update(key, value) {
    update("state", key, value);
  },
};

module.exports = { secrets, state, sessionFile, configDir };
