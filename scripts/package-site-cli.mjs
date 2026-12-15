import {execFileSync} from 'node:child_process';
import {mkdtemp, copyFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

// npm supplies its own executable path to build lifecycle scripts on every OS.
const temporary = await mkdtemp(join(tmpdir(), 'sanzo-package-'));
try {
  const packed = execFileSync(process.execPath, [process.env.npm_execpath, 'pack', './cli', '--ignore-scripts', '--json', '--pack-destination', temporary], {encoding: 'utf8'});
  const [{filename}] = JSON.parse(packed);
  await copyFile(join(temporary, filename), 'dist/client/sanzo-cli.tgz');
} finally {
  await rm(temporary, {recursive: true, force: true});
}
