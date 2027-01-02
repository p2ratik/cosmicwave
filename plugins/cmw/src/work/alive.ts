/**
 * Whether a process has this id now. The system gives an exited process's id to a new one, so a
 * session that crashed can look alive: it then shows as one that cannot be reached instead of
 * closed. Nothing goes to the wrong program, because a pointer goes to the address in a fresh record.
 */
export function isAlive(pid: number): boolean {
  try {
    return process.kill(pid, 0); // Signal 0 only asks.
  } catch (error) {
    // It is there, but another user's or an elevated one.
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}
