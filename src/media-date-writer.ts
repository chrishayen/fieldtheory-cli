import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { utimes } from 'node:fs/promises';
import path from 'node:path';

export function mediaDateArguments(file: string, iso: string): string[] {
  if (/[\r\n]/.test(file)) throw new Error('Media date paths cannot contain line breaks');
  const stamp = iso.replace(/^(\d{4})-(\d{2})-(\d{2})T/, '$1:$2:$3 ').replace('Z', '+00:00');
  return ['-overwrite_original', '-api', 'QuickTimeUTC=1', `-AllDates=${stamp}`,
    `-SubSecTimeOriginal=${iso.slice(20, 23)}`, '-OffsetTimeOriginal=+00:00', `-XMP:DateCreated=${iso}`, path.resolve(file)];
}

/** ExifTool's documented stay_open protocol avoids loading Perl for every image.
 * One request at a time; status markers report each write's actual exit status.
 */
export class MediaDateWriter {
  private child?: ChildProcessWithoutNullStreams;
  private pending?: { id: number; resolve: () => void; reject: (error: Error) => void; timer: NodeJS.Timeout };
  private sequence = 0;
  private output = '';
  private errors = '';
  private failure?: Error;

  private start(): void {
    if (this.child) return;
    this.child = spawn('exiftool', ['-stay_open', 'True', '-@', '-'], { windowsHide: true });
    this.child.stdout.setEncoding('utf8');
    this.child.stdout.on('data', chunk => {
      this.output += chunk;
      if (!this.pending) { this.output = ''; return; }
      const match = new RegExp(`\\{ft-date-${this.pending.id}:(\\d+)\\}`).exec(this.output);
      if (!match) return;
      const pending = this.pending;
      this.pending = undefined;
      clearTimeout(pending.timer);
      this.output = '';
      if (match[1] === '0') pending.resolve();
      else pending.reject(new Error(`ExifTool date write failed (status ${match[1]}): ${this.errors.trim()}`));
    });
    this.child.stderr.setEncoding('utf8');
    this.child.stderr.on('data', chunk => { this.errors = (this.errors + chunk).slice(-8192); });
    this.child.on('error', error => this.fail((error as NodeJS.ErrnoException).code === 'ENOENT'
      ? new Error('Bookmark image dates require ExifTool on PATH; install it and rerun ft people.') : error));
    this.child.stdin.on('error', error => this.fail(error));
    this.child.on('exit', code => {
      if (this.pending) this.fail(new Error(`ExifTool exited during a date write (${code})`));
    });
  }

  private fail(error: Error): void {
    this.failure = error;
    if (!this.pending) return;
    clearTimeout(this.pending.timer);
    this.pending.reject(error);
    this.pending = undefined;
  }

  async write(file: string, iso: string): Promise<void> {
    const args = mediaDateArguments(file, iso);
    if (this.failure) throw this.failure;
    if (this.pending) throw new Error('A media date write is already running');
    this.start();
    this.errors = '';
    this.output = '';
    const id = ++this.sequence;
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.fail(new Error('ExifTool date write timed out'));
        this.child?.kill();
      }, 60000);
      this.pending = { id, resolve, reject, timer };
      this.child!.stdin.write([...args, '-echo3', `{ft-date-${id}:` + '${status}}', `-execute${id}`, ''].join('\n'));
    });
    const date = new Date(iso);
    await utimes(file, date, date);
  }

  async close(): Promise<void> {
    const child = this.child;
    if (!child || child.exitCode !== null || child.signalCode !== null || !child.pid) return;
    await new Promise<void>(resolve => {
      const timer = setTimeout(() => { child.kill(); }, 2000);
      child.once('exit', () => { clearTimeout(timer); resolve(); });
      child.stdin.end('-stay_open\nFalse\n');
    });
  }
}
