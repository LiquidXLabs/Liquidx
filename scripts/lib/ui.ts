const color = (code: number) => (s: string) => (process.stdout.isTTY ? `\x1b[${code}m${s}\x1b[0m` : s);

export const bold = color(1);
export const dim = color(2);
export const red = color(31);
export const green = color(32);
export const yellow = color(33);
export const cyan = color(36);

let stepNo = 0;

export function step(title: string): void {
  stepNo += 1;
  console.log(`\n${bold(cyan(`[${stepNo}] ${title}`))}`);
}

export function info(label: string, value: string): void {
  console.log(`    ${dim(label.padEnd(14))} ${value}`);
}

export function ok(msg: string): void {
  console.log(`    ${green('✔')} ${msg}`);
}

export function rejected(msg: string): void {
  console.log(`    ${yellow('✘ rejected as expected:')} ${msg}`);
}

export function fail(msg: string): never {
  console.error(`    ${red('✘')} ${msg}`);
  process.exit(1);
}

export function link(label: string, url: string): void {
  console.log(`    ${dim(label.padEnd(14))} ${url}`);
}
