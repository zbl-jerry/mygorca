import { createHash } from 'node:crypto'
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

export const bundleSwap = String.raw`original=$(/usr/bin/stat -f '%d:%i' "$target") || exit 1
[ -d "$work" ] && [ ! -L "$work" ] || exit 1
printf '%s\n' "$version" >"$work/update" || exit 1
marker=$(/usr/bin/stat -f '%d:%i' "$work/update") || exit 1
/bin/mkdir "$prev" || exit 1
(
    [ ! -L "$prev" ] && cd -P "$prev" || exit 1
    if ! /bin/link "$work/update" update; then
        [ . -ef "$prev" ] && /bin/rmdir "$prev"
        exit 1
    fi
    [ . -ef "$prev" ] && [ ! -L "$prev" ]
) || exit 1
old="$prev/$(/usr/bin/basename "$target")"
if ! /bin/mv "$target" "$old" || ! /bin/mv "$new" "$target"; then
    if [ ! -e "$target" ] && [ ! -L "$target" ]; then
        [ "$(/usr/bin/stat -f '%d:%i' "$old")" = "$original" ] || exit 1
        /bin/mv "$old" "$target" || exit 1
    fi
    [ "$(/usr/bin/stat -f '%d:%i' "$target")" = "$original" ] || exit 1
    [ "$(/usr/bin/stat -f '%d:%i' "$prev/update")" = "$marker" ] || exit 1
    /bin/rm "$prev/update" && /bin/rmdir "$prev"
    exit 1
fi`

// MyGo confirms an update on any window show or normal quit, even a startup failure.
export function enableManualStart(work, tools) {
  const source = join(tools, 'updater_rollback.go')
  const rollback = readFileSync(source, 'utf8')
  if (
    createHash('sha256').update(rollback).digest('hex') !==
    '1c435061f5652e421f015e7994488c21e5f8d9a76042a388ab0952ce87e31037'
  ) {
    throw new Error('Review MyGo startup confirmation before changing the pinned version')
  }
  // A failed start does not establish that the previous app can read the current data.
  const manual = rollback
    .replace(
      /\/\/ checkUpdatedStart judges[\s\S]*?(?=\/\/ firstStart holds)/,
      String.raw`func validPendingStart(prev, version string) bool {
    mark, err := os.ReadFile(filepath.Join(prev, "update"))
    return err == nil && version != "" && (string(mark) == version+"\n" || string(mark) == version+"\nstarted\n")
}

func checkUpdatedStart(target, version string) bool {
    prev := previousDir(target)
    if !validPendingStart(prev, version) {
        return false
    }
    lock, err := openSingleInstanceLock(filepath.Join(prev, "started.lock"))
    if err != nil || lock == nil {
        return false
    }
    firstStart.Lock()
    defer firstStart.Unlock()
    if firstStart.lock != nil || !validPendingStart(prev, version) {
        lock.Close()
        return false
    }
    firstStart.lock, firstStart.target, firstStart.version = lock, target, version
    return false
}

`
    )
    .replace(
      /func confirmUpdate\(target, version string\) \{[\s\S]*?(?=\/\/ deletingPrevious counts)/,
      `func confirmUpdate(target, version string) {
    prev := previousDir(target)
    firstStart.Lock()
    defer firstStart.Unlock()
    lock := firstStart.lock
    if lock == nil || firstStart.target != target || firstStart.version != version {
        return
    }
    held, err := lock.Stat()
    current, statErr := os.Lstat(filepath.Join(prev, "started.lock"))
    if err != nil || statErr != nil || !os.SameFile(held, current) || !validPendingStart(prev, version) {
        return
    }
    aside := prev + ".old-" + strconv.Itoa(os.Getpid())
    if err := os.Rename(prev, aside); err != nil {
        return
    }
    lock.Close()
    firstStart.lock, firstStart.target, firstStart.version = nil, "", ""
    deletingPrevious.Go(func() { _ = os.RemoveAll(aside) })
}

`
    )
    .replace(
      'if first {\n\t\toff := watchFirstStart()\n\t\tfirstStart.Lock()\n\t\tif firstStart.target != "" {\n\t\t\tfirstStart.off = off\n\t\t\tfirstStart.Unlock()\n\t\t} else {\n\t\t\tfirstStart.Unlock()\n\t\t\toff()\n\t\t}\n\t} else {',
      'if !first {'
    )
  if (
    !manual.includes('if !first {') ||
    manual.includes('restorePrevious(prev, target);') ||
    !manual.includes('validPendingStart(prev, version) {') ||
    !manual.includes('!os.SameFile(held, current)')
  ) {
    throw new Error('Cannot enable manual startup confirmation')
  }
  const updater = join(tools, 'updater.go')
  const install = readFileSync(updater, 'utf8')
  if (
    createHash('sha256').update(install).digest('hex') !==
    'bd493adc4095668a8588fc0a2c480e4644185e2b7e8a774e177ab6b3a03dd7ca'
  ) {
    throw new Error('Review the MyGo bundle swap before changing the pinned version')
  }
  // Reserve the backup and persist its marker before moving the installed app out of place.
  const guarded = install
    .replace(
      'stageBundle(work, dir, target, m.Version)',
      'stageBundle(ctx, work, dir, target, m.Version)'
    )
    .replace('func stageBundle(work,', 'func stageBundle(ctx context.Context, work,')
    .replace('p.helper = exec.Command("/bin/sh",', 'p.helper = exec.Command("/bin/bash",')
    .replace(
      'if err := p.helper.Start(); err != nil {',
      `guard, ok := ctx.(interface{ SnapshotPipes() []*os.File; VerifyBundles(string, string, string) error })
    if !ok || ctx.Err() != nil {
        return errors.New("missing profile maintenance owner")
    }
    if err := guard.VerifyBundles(target, p.bundle, version); err != nil {
        return err
    }
    p.helper.Env = []string{"PATH=/usr/bin:/bin"}
    p.helper.ExtraFiles = guard.SnapshotPipes()
    if len(p.helper.ExtraFiles) != 2 {
        return errors.New("missing profile maintenance pipes")
    }
    if err := p.helper.Start(); err != nil {`
    )
    .replace(
      'while kill -0 "$pid" 2>/dev/null; do sleep 0.05; done',
      String.raw`while kill -0 "$pid" 2>/dev/null; do
    [ "$SECONDS" -lt 60 ] || exit 1
    /bin/sleep 0.1
done`
    )
    .replace(
      /if mv "\$target" "\$work\/old"; then[\s\S]*?(?=\nrelaunch=)/,
      String.raw`umask 077
[ -f "$work/relaunch" ] && [ ! -L "$work/relaunch" ] || exit 1
printf 'SWAP\n' >&3 || exit 1
IFS= read -r -t 180 reply <&4 && [ "$reply" = MYGORCA_SWAP_READY ] || exit 1
[ -d "$target" ] && [ ! -L "$target" ] && [ -d "$new" ] && [ ! -L "$new" ] || exit 1
${bundleSwap}
printf 'RELEASE\n' >&3 || exit 1
IFS= read -r -t 10 reply <&4 && [ "$reply" = MYGORCA_RELEASED ] || exit 1
exec 3>&- 4<&-`
    )
  if (
    !guarded.includes('p.helper.ExtraFiles = guard.SnapshotPipes()') ||
    !guarded.includes('MYGORCA_SWAP_READY') ||
    guarded === install ||
    guarded.includes('rm -rf "$prev"')
  ) {
    throw new Error('Cannot protect the previous MyGo bundle')
  }
  writeFileSync(updater, guarded)
  writeFileSync(source, manual)
  appendFileSync(join(work, 'go.mod'), '\nreplace github.com/egoist/mygo => ./tools\n')
}
