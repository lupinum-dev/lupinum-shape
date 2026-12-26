// Installs the packed packages into an empty project, the way a user does, and runs them: a missing
// file, export or dependency does not show in the workspace. Run after `pnpm build:packages`.
import { execFileSync, spawn } from 'node:child_process'
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'

const project = mkdtempSync(join(tmpdir(), 'lupinum-shape-packed-'))
const run = (command, args, options = {}) => execFileSync(command, args, { cwd: project, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'], ...options })

try {
  for (const name of ['shape', 'shape-mcp'])
    run('pnpm', ['pack', '--pack-destination', project], { cwd: join('packages', name) })
  const packs = Object.fromEntries(readdirSync(project).map(file => [file.includes('shape-mcp') ? '@lupinum/shape-mcp' : '@lupinum/shape', `file:./${file}`]))
  // The override makes the server use the packed library, not one from npm.
  writeFileSync(join(project, 'package.json'), JSON.stringify({ private: true, type: 'module', dependencies: { ...packs, effect: '^4.0.0' }, overrides: { '@lupinum/shape': '$@lupinum/shape' } }))
  run('npm', ['install', '--no-audit', '--no-fund', '--ignore-scripts', '--prefer-offline'])

  writeFileSync(join(project, 'use.mjs'), `
    import { createDocument, executeCommand, exportSketchSvg } from '@lupinum/shape'
    for (const entry of ['commands', 'constraints', 'export', 'geometry', 'model', 'schema', 'transactions']) await import('@lupinum/shape/' + entry)
    const result = executeCommand(createDocument({ title: 'Circle' }), { type: 'createCircle', payload: { center: { kind: 'new', point: { x: 0, y: 0 } }, construction: false, radius: 25 } })
    console.log(exportSketchSvg(result.after.sketch).svg)`)
  check('library exports a circle', run('node', ['use.mjs']).includes('<svg'))

  const server = spawn(join(project, 'node_modules', '.bin', 'shape-mcp'), [], { cwd: project, stdio: ['pipe', 'pipe', 'inherit'] })
  try {
    const lines = createInterface({ input: server.stdout })[Symbol.asyncIterator]()
    let id = 0
    const ask = async (method, params) => {
      server.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params })}\n`)
      const { result, error } = JSON.parse((await lines.next()).value)
      if (error) throw new Error(`${method}: ${error.message}`)
      return result
    }
    await ask('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test-packed', version: '1' } })
    server.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`)
    check('server lists the logo tools', (await ask('tools/list', {})).tools.some(tool => tool.name === 'sketch'))
    check('server hands out the method', JSON.stringify(await ask('prompts/get', { name: 'logo', arguments: { brief: 'A bakery' } })).includes('A bakery'))
    const logo = { title: 'Dot', shapes: { a: { circle: [0, 0], r: 20 } }, mark: [{ area: 'a' }], word: { text: 'Dot' } }
    const drawn = await ask('tools/call', { name: 'draw', arguments: { name: 'dot', logo } })
    check('server draws a picture', drawn.content.some(part => part.type === 'image'))
    await ask('tools/call', { name: 'present', arguments: { name: 'dot', slides: ['cover'] } })
    check('server writes the PDF', existsSync(join(project, 'logos', 'dot', 'dot-presentation.pdf')))
  }
  finally {
    server.kill()
  }
}
finally {
  rmSync(project, { recursive: true, force: true })
}

function check(what, ok) {
  if (!ok) throw new Error(`Packed packages: ${what} failed`)
  console.log(`ok: ${what}`)
}
