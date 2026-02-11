const fs = require("fs");
const path = require("path");

exports.default = async function (context) {
  if (context.electronPlatformName !== "linux") return;

  const { appOutDir } = context;
  const name = context.packager.executableName;
  const bin = path.join(appOutDir, name);
  const real = bin + ".bin";

  fs.renameSync(bin, real);
  fs.writeFileSync(
    bin,
    `#!/bin/bash\nexec "$(dirname "$0")/${name}.bin" --no-sandbox "$@"\n`
  );
  fs.chmodSync(bin, 0o755);
};
