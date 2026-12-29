// The egress limits (EGRESS_SCRIPT, docs/abuse.md) as the kernel applies them: the script run in
// a network namespace that stands for the computer, between a thread's namespace and one that
// stands for the internet and answers at every address.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { EGRESS_SCRIPT } from '../src/cloud-bootstrap.js'

/**
 * How to be root in namespaces of one's own here: as oneself where the system allows it, else
 * with sudo (GitHub's runners). Null: neither, or no iptables.
 */
function namespaces() {
  if (process.platform !== 'linux') return null
  const probe = 'command -v ip >/dev/null && iptables -t mangle -nL >/dev/null'
  return (
    [
      ['unshare', '-Urnm'],
      ['sudo', '-n', 'unshare', '-nm'],
    ].find(([cmd, ...args]) => spawnSync(cmd!, [...args, 'sh', '-c', probe]).status === 0) ?? null
  )
}

// Opens every connection at once from one source, and says how many were answered (refused
// counts: it got there) within `wait` ms. SYNs dropped are sent again after a second.
const CLIENT = `
const [kind, source, count, wait] = process.argv.slice(2)
const net = require('node:net')
const many = (i) => '198.18.' + (i >> 8) + '.' + (i & 255)
let answered = 0
const target = {
  host: () => ({ host: '198.51.100.1', port: 443 }),
  few: (i) => ({ host: many(i % 20), port: 443 }),
  hosts: (i) => ({ host: many(i), port: 443 }),
  ports: (i) => ({ host: '198.51.100.1', port: 1024 + i }),
}[kind]
if (kind === 'dns') {
  const dgram = require('node:dgram')
  for (let i = 0; i < count; i++) {
    const s = dgram.createSocket('udp4')
    s.on('error', () => {})
    s.bind(0, source, () => s.send('x', 53, '10.231.255.254'))
  }
} else
  for (let i = 0; i < count; i++) {
    const s = net.connect({ ...target(i), localAddress: source })
    s.on('connect', () => answered++)
    s.on('error', (e) => e.code === 'ECONNREFUSED' && answered++)
  }
setTimeout(() => { console.log(answered); process.exit() }, Number(wait))
`

const SETUP = `set -eu
mount -t tmpfs tmpfs /run
ip netns add thread
ip netns add internet
ip link set lo up
ip addr add 10.231.255.254/32 dev lo
ip link add btn1 type veth peer name eth0 netns thread
ip addr add 10.231.0.1/24 dev btn1
ip link set btn1 up
for A in 2 3 4 5 6 7; do ip -n thread addr add 10.231.0.$A/24 dev eth0; done
ip -n thread link set eth0 up
ip -n thread route add default via 10.231.0.1
ip link add out type veth peer name eth0 netns internet
ip addr add 192.0.2.1/24 dev out
ip link set out up
ip -n internet addr add 192.0.2.2/24 dev eth0
ip -n internet link set lo up
ip -n internet link set eth0 up
ip -n internet route add default via 192.0.2.1
ip -n internet route add local 198.18.0.0/15 dev lo
ip -n internet route add local 198.51.100.0/24 dev lo
ip route add default via 192.0.2.2
echo 1 >/proc/sys/net/ipv4/ip_forward
iptables -A INPUT -i btn1 -d 10.231.255.254 -p udp --dport 53 -j ACCEPT
sh "$DIR/egress" apply >&2
scan() { sh "$DIR/egress" counts | awk '$1 == "scan" { print $2 }'; }
# <name> <what> <source> <connections> <ms>: "<name> <answered> <dropped as a scan>"
try() {
  BEFORE=$(scan)
  ANSWERED=$(ip netns exec thread "$NODE" "$DIR/client.cjs" "$2" "10.231.0.$3" "$4" "$5")
  echo "$1 $ANSWERED $(($(scan) - BEFORE))"
}
`

test('many HTTPS connections to one host pass, a scan of hosts or ports does not', (t) => {
  const own = namespaces()
  if (!own) {
    // Never skipped where every pull request is checked.
    assert.ok(!process.env.GITHUB_ACTIONS || process.platform !== 'linux', 'no namespaces in CI')
    return t.skip('needs iptables and network namespaces')
  }
  const dir = mkdtempSync(join(tmpdir(), 'egress-limits-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  // Only root's group exists in the namespaces.
  writeFileSync(join(dir, 'egress'), EGRESS_SCRIPT.replace('GROUP=brigade-teammates', 'GROUP=root'))
  writeFileSync(join(dir, 'client.cjs'), CLIENT)
  writeFileSync(
    join(dir, 'run'),
    `DIR='${dir}'\nNODE='${process.execPath}'\n${SETUP}
try lookup host 2 3000 900
try dns dns 3 3000 900
echo "resolver $(iptables -nvxL INPUT | awk '/dpt:53/ { print $1 }') 0"
try hosts hosts 4 3000 3500
try ports ports 5 3000 900
try flood host 6 8000 900
try spread few 7 8000 900
`,
  )
  const [cmd, ...args] = own
  const result = spawnSync(cmd!, [...args, 'sh', join(dir, 'run')], {
    encoding: 'utf8',
    timeout: 60_000,
  })
  assert.equal(result.status, 0, result.stderr)
  t.diagnostic(result.stdout.trim().replaceAll('\n', '; '))
  const seen = Object.fromEntries(
    result.stdout
      .trim()
      .split('\n')
      .map((line) => {
        const [name, answered, dropped] = line.split(' ')
        return [name, { answered: Number(answered), dropped: Number(dropped) }]
      }),
  )
  // A bulk lookup on one API, over the limit per source: all of it passes, nothing to report.
  assert.deepEqual(seen.lookup, { answered: 3000, dropped: 0 })
  // Names a thread resolves go to the computer's own resolver, which the limits do not count.
  assert.equal(seen.resolver!.answered, 3000)
  assert.equal(seen.dns!.dropped, 0)
  // Many hosts on 443: the burst and 100 a second, SYNs sent again included.
  assert.ok(seen.hosts!.answered >= 1000 && seen.hosts!.answered < 1800, result.stdout)
  assert.ok(seen.hosts!.dropped > 1000, result.stdout)
  // Many ports of one host.
  assert.ok(seen.ports!.answered >= 1000 && seen.ports!.answered < 1800, result.stdout)
  assert.ok(seen.ports!.dropped > 1000, result.stdout)
  // One host still has a limit.
  assert.ok(seen.flood!.answered >= 5000 && seen.flood!.answered < 7500, result.stdout)
  assert.ok(seen.flood!.dropped > 500, result.stdout)
  // Spread over 20 hosts: the same limit for all, not one each.
  assert.ok(seen.spread!.answered >= 5000 && seen.spread!.answered < 7500, result.stdout)
  assert.ok(seen.spread!.dropped > 500, result.stdout)
})
