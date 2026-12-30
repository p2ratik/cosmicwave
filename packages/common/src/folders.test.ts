import { describe, expect, it } from 'vitest';
import { normalFolder, selfAndAbove, tooWide } from './folders';

describe('normalFolder', () => {
  it('C:\\Projects\\X\\ and c:\\projects\\x are one folder on Windows and two on Linux', () => {
    const ways = [
      'C:\\Projects\\X\\',
      'c:\\projects\\x',
      'C:/Projects/X',
      'C:\\Projects\\y\\..\\.\\X',
    ];
    for (const way of ways) expect(normalFolder(way, 'win32'), way).toBe('c:\\projects\\x');
    expect(normalFolder('/projects/./X/../X/', 'linux')).toBe('/projects/X');
    expect(normalFolder('/projects/x', 'linux')).toBe('/projects/x');
    expect(normalFolder('C:\\Projects\\X\\', 'linux')).not.toBe(
      normalFolder('c:\\projects\\x', 'linux'),
    );
  });

  it('a drive root keeps its separator', () => {
    expect(normalFolder('C:\\', 'win32')).toBe('c:\\');
    expect(normalFolder('\\\\Server\\Share', 'win32')).toBe('\\\\server\\share\\');
    expect(normalFolder('/', 'linux')).toBe('/');
  });
});

describe('selfAndAbove', () => {
  it('lists the folder and those above it, nearest first, down to the root', () => {
    expect(selfAndAbove('C:\\Projects\\X\\', 'win32')).toEqual([
      'c:\\projects\\x',
      'c:\\projects',
      'c:\\',
    ]);
    expect(selfAndAbove('/w/Acme/', 'linux')).toEqual(['/w/Acme', '/w', '/']);
    expect(selfAndAbove('/', 'linux')).toEqual(['/']);
  });
});

describe('tooWide', () => {
  const HOME = 'C:\\Users\\Riya';

  it("home, the folder above it and a drive's root are too wide, a folder below home is not", () => {
    for (const folder of ['c:/users/riya/', 'C:\\Users', 'C:\\', 'D:\\', '\\\\server\\share']) {
      expect(tooWide(folder, HOME, 'win32'), folder).toBe(true);
    }
    expect(tooWide('C:\\Users\\Riya\\api', HOME, 'win32')).toBe(false);
    expect(tooWide('D:\\api', HOME, 'win32')).toBe(false);
  });

  it('holds on Linux too, where a neighbour of home is not too wide', () => {
    for (const folder of ['/home/riya/', '/home', '/']) {
      expect(tooWide(folder, '/home/riya', 'linux'), folder).toBe(true);
    }
    expect(tooWide('/home/riya/api', '/home/riya/', 'linux')).toBe(false);
    expect(tooWide('/home/ravi', '/home/riya', 'linux')).toBe(false);
  });
});
