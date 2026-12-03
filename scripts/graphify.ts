import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import ts from 'typescript';

interface GraphNode {
  id: string;
  label: string;
  file_type: 'code' | 'document' | 'schema';
  node_kind: 'file' | 'component' | 'function' | 'interface' | 'collection' | 'endpoint';
  source_file: string;
  source_location: string | null;
  community: number;
  community_name: string;
  degree?: number;
  lines?: number;
}

interface GraphEdge {
  source: string;
  target: string;
  relation: 'imports' | 'calls' | 'defines' | 'reads_collection' | 'writes_collection' | 'renders' | 'exposes_endpoint';
  confidence: 'EXTRACTED' | 'INFERRED';
  confidence_score: number;
  source_file: string;
  source_location: string | null;
  weight: number;
}

interface GraphData {
  directed: boolean;
  multigraph: boolean;
  graph: {
    project: string;
    generated_at: string;
    total_files: number;
    total_lines: number;
    communities: Record<number, string>;
  };
  nodes: GraphNode[];
  links: GraphEdge[];
}

const COMMUNITY_MAP: Record<number, string> = {
  0: 'Core & Entry Points',
  1: 'Public Storefront & Catalog (Tours, Activities, Meals, Rentals, Merch)',
  2: 'Checkout, Bookings & Accounting Sync',
  3: 'Admin Dashboard & Inventory Management',
  4: 'Enterprise Plugins (Accounting, POS, RFID, CRM, OTA)',
  5: 'Firebase, Auth & Context Providers',
  6: 'Shared UI Components & Modals',
  7: 'Firestore Collections & Security Schema',
};

function detectCommunity(relPath: string, kind: GraphNode['node_kind']): number {
  if (kind === 'collection' || relPath === 'firestore.rules' || relPath === 'firebase-blueprint.json') return 7;
  if (relPath === 'server.ts' || relPath === 'src/App.tsx' || relPath === 'src/main.tsx' || relPath === 'src/types.ts') return 0;
  if (relPath.startsWith('src/plugins/')) return 4;
  if (relPath.includes('Checkout') || relPath.includes('Booking') || relPath.includes('Voucher') || relPath.includes('Invoice')) return 2;
  if (relPath.startsWith('src/pages/Admin') || relPath.startsWith('src/components/Admin/')) return 3;
  if (relPath.startsWith('src/pages/')) return 1;
  if (relPath.startsWith('src/lib/') || relPath.startsWith('src/services/')) return 5;
  return 6;
}

function walkSourceFiles(dir: string, rootDir: string, acc: string[] = []): string[] {
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.name.startsWith('.') || ['node_modules', 'dist', 'graphify-out'].includes(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkSourceFiles(full, rootDir, acc);
    } else if (/\.(ts|tsx)$/.test(entry.name) && !entry.name.endsWith('.d.ts')) {
      acc.push(path.relative(rootDir, full).replace(/\\/g, '/'));
    }
  }
  return acc;
}

function getLineNumber(sf: ts.SourceFile, pos: number): number {
  return sf.getLineAndCharacterOfPosition(pos).line + 1;
}

export function buildGraph(rootDir: string): GraphData {
  const files = walkSourceFiles(path.join(rootDir, 'src'), rootDir);
  if (fs.existsSync(path.join(rootDir, 'server.ts'))) {
    files.unshift('server.ts');
  }

  const nodesMap = new Map<string, GraphNode>();
  const links: GraphEdge[] = [];
  let totalLines = 0;

  const addNode = (node: GraphNode) => {
    if (!nodesMap.has(node.id)) {
      nodesMap.set(node.id, node);
    }
  };

  const addEdge = (edge: GraphEdge) => {
    if (edge.source === edge.target) return;
    const exists = links.some(
      l => l.source === edge.source && l.target === edge.target && l.relation === edge.relation
    );
    if (!exists) {
      links.push(edge);
    }
  };

  for (const relFile of files) {
    const absPath = path.join(rootDir, relFile);
    const content = fs.readFileSync(absPath, 'utf8');
    const lineCount = content.split('\n').length;
    totalLines += lineCount;

    const sf = ts.createSourceFile(
      relFile,
      content,
      ts.ScriptTarget.Latest,
      true,
      relFile.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS
    );

    const comm = detectCommunity(relFile, 'file');
    const fileNodeId = `file:${relFile}`;
    addNode({
      id: fileNodeId,
      label: relFile,
      file_type: 'code',
      node_kind: 'file',
      source_file: relFile,
      source_location: `L1-L${lineCount}`,
      community: comm,
      community_name: COMMUNITY_MAP[comm],
      lines: lineCount,
    });

    const visit = (node: ts.Node, parentSymbolId: string = fileNodeId) => {
      // 1. Imports
      if (ts.isImportDeclaration(node) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
        const spec = node.moduleSpecifier.text;
        if (spec.startsWith('.')) {
          const resolvedBase = path.posix.normalize(path.posix.join(path.posix.dirname(relFile), spec));
          const candidates = [
            `${resolvedBase}.tsx`,
            `${resolvedBase}.ts`,
            `${resolvedBase}/index.tsx`,
            `${resolvedBase}/index.ts`,
          ];
          const matched = candidates.find(c => files.includes(c));
          if (matched) {
            const startLine = getLineNumber(sf, node.getStart(sf));
            addEdge({
              source: fileNodeId,
              target: `file:${matched}`,
              relation: 'imports',
              confidence: 'EXTRACTED',
              confidence_score: 1.0,
              source_file: relFile,
              source_location: `L${startLine}`,
              weight: 1.0,
            });
          }
        }
      }

      // 2. Interfaces & Types
      if (ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node)) {
        const name = node.name.text;
        const startLine = getLineNumber(sf, node.getStart(sf));
        const endLine = getLineNumber(sf, node.getEnd());
        const symId = `type:${relFile}:${name}`;
        addNode({
          id: symId,
          label: name,
          file_type: 'schema',
          node_kind: 'interface',
          source_file: relFile,
          source_location: `L${startLine}-L${endLine}`,
          community: comm,
          community_name: COMMUNITY_MAP[comm],
          lines: endLine - startLine + 1,
        });
        addEdge({
          source: fileNodeId,
          target: symId,
          relation: 'defines',
          confidence: 'EXTRACTED',
          confidence_score: 1.0,
          source_file: relFile,
          source_location: `L${startLine}-L${endLine}`,
          weight: 1.0,
        });
      }

      // 3. Functions & Components
      let currentSymbolId = parentSymbolId;
      if (ts.isFunctionDeclaration(node) && node.name) {
        const name = node.name.text;
        const startLine = getLineNumber(sf, node.getStart(sf));
        const endLine = getLineNumber(sf, node.getEnd());
        const isComp = /^[A-Z]/.test(name) && relFile.endsWith('.tsx');
        const symId = `${isComp ? 'comp' : 'fn'}:${relFile}:${name}`;
        addNode({
          id: symId,
          label: name,
          file_type: 'code',
          node_kind: isComp ? 'component' : 'function',
          source_file: relFile,
          source_location: `L${startLine}-L${endLine}`,
          community: comm,
          community_name: COMMUNITY_MAP[comm],
          lines: endLine - startLine + 1,
        });
        addEdge({
          source: parentSymbolId,
          target: symId,
          relation: 'defines',
          confidence: 'EXTRACTED',
          confidence_score: 1.0,
          source_file: relFile,
          source_location: `L${startLine}-L${endLine}`,
          weight: 1.0,
        });
        currentSymbolId = symId;
      } else if (
        ts.isVariableDeclaration(node) &&
        ts.isIdentifier(node.name) &&
        node.initializer &&
        (ts.isArrowFunction(node.initializer) || ts.isFunctionExpression(node.initializer))
      ) {
        const name = node.name.text;
        const startLine = getLineNumber(sf, node.getStart(sf));
        const endLine = getLineNumber(sf, node.getEnd());
        if (endLine - startLine >= 5 || /^[A-Z]/.test(name)) {
          const isComp = /^[A-Z]/.test(name) && relFile.endsWith('.tsx');
          const symId = `${isComp ? 'comp' : 'fn'}:${relFile}:${name}`;
          addNode({
            id: symId,
            label: name,
            file_type: 'code',
            node_kind: isComp ? 'component' : 'function',
            source_file: relFile,
            source_location: `L${startLine}-L${endLine}`,
            community: comm,
            community_name: COMMUNITY_MAP[comm],
            lines: endLine - startLine + 1,
          });
          addEdge({
            source: parentSymbolId,
            target: symId,
            relation: 'defines',
            confidence: 'EXTRACTED',
            confidence_score: 1.0,
            source_file: relFile,
            source_location: `L${startLine}-L${endLine}`,
            weight: 1.0,
          });
          currentSymbolId = symId;
        }
      }

      // 4. Firestore collection() / doc() calls & Express endpoints
      if (ts.isCallExpression(node)) {
        const exprText = node.expression.getText(sf);
        const startLine = getLineNumber(sf, node.getStart(sf));
        if ((exprText === 'collection' || exprText === 'doc') && node.arguments.length >= 2) {
          const secondArg = node.arguments[1];
          if (ts.isStringLiteral(secondArg)) {
            const collName = secondArg.text.split('/')[0];
            if (collName && /^[a-zA-Z0-9_-]+$/.test(collName)) {
              const collId = `collection:${collName}`;
              addNode({
                id: collId,
                label: `firestore:${collName}`,
                file_type: 'schema',
                node_kind: 'collection',
                source_file: 'firestore.rules',
                source_location: null,
                community: 7,
                community_name: COMMUNITY_MAP[7],
              });
              // Determine read vs write from surrounding text
              const parentText = node.parent ? node.parent.getText(sf) : '';
              const isWrite = /addDoc|setDoc|updateDoc|deleteDoc/.test(parentText);
              addEdge({
                source: currentSymbolId,
                target: collId,
                relation: isWrite ? 'writes_collection' : 'reads_collection',
                confidence: 'EXTRACTED',
                confidence_score: 0.95,
                source_file: relFile,
                source_location: `L${startLine}`,
                weight: 1.2,
              });
            }
          }
        }

        // Express API routes in server.ts
        if (relFile === 'server.ts' && /^app\.(get|post|put|delete)$/.test(exprText) && node.arguments.length >= 1) {
          const routeArg = node.arguments[0];
          if (ts.isStringLiteral(routeArg) && routeArg.text.startsWith('/api/')) {
            const epId = `endpoint:${exprText.replace('app.', '').toUpperCase()} ${routeArg.text}`;
            addNode({
              id: epId,
              label: `${exprText.replace('app.', '').toUpperCase()} ${routeArg.text}`,
              file_type: 'code',
              node_kind: 'endpoint',
              source_file: relFile,
              source_location: `L${startLine}`,
              community: 0,
              community_name: COMMUNITY_MAP[0],
            });
            addEdge({
              source: fileNodeId,
              target: epId,
              relation: 'exposes_endpoint',
              confidence: 'EXTRACTED',
              confidence_score: 1.0,
              source_file: relFile,
              source_location: `L${startLine}`,
              weight: 1.0,
            });
          }
        }
      }

      ts.forEachChild(node, child => visit(child, currentSymbolId));
    };

    visit(sf);
  }

  // Compute node degrees
  const degreeMap = new Map<string, number>();
  for (const link of links) {
    degreeMap.set(link.source, (degreeMap.get(link.source) || 0) + 1);
    degreeMap.set(link.target, (degreeMap.get(link.target) || 0) + 1);
  }
  for (const node of nodesMap.values()) {
    node.degree = degreeMap.get(node.id) || 0;
  }

  return {
    directed: true,
    multigraph: false,
    graph: {
      project: 'bali-adventours-enterprise',
      generated_at: new Date().toISOString(),
      total_files: files.length,
      total_lines: totalLines,
      communities: COMMUNITY_MAP,
    },
    nodes: Array.from(nodesMap.values()),
    links,
  };
}

function generateArtifacts(rootDir: string, data: GraphData) {
  const outDir = path.join(rootDir, 'graphify-out');
  const wikiDir = path.join(outDir, 'wiki');
  fs.mkdirSync(wikiDir, { recursive: true });

  // 1. Write graph.json
  fs.writeFileSync(path.join(outDir, 'graph.json'), JSON.stringify(data, null, 2), 'utf8');

  // 2. Write manifest.json for incremental updates
  const manifest: Record<string, string> = {};
  for (const node of data.nodes.filter(n => n.node_kind === 'file')) {
    const abs = path.join(rootDir, node.source_file);
    if (fs.existsSync(abs)) {
      manifest[node.source_file] = crypto.createHash('md5').update(fs.readFileSync(abs)).digest('hex');
    }
  }
  fs.writeFileSync(path.join(outDir, 'manifest.json'), JSON.stringify(manifest, null, 2), 'utf8');

  // Sort God Nodes (highest degree)
  const godNodes = [...data.nodes].sort((a, b) => (b.degree || 0) - (a.degree || 0)).slice(0, 15);
  const collectionNodes = data.nodes.filter(n => n.node_kind === 'collection').sort((a, b) => (b.degree || 0) - (a.degree || 0));
  const adminComponents = data.nodes
    .filter(n => (n.source_file.includes('Admin') || n.source_file.startsWith('src/plugins/')) && n.node_kind !== 'file')
    .sort((a, b) => (b.lines || 0) - (a.lines || 0));

  // 3. Write GRAPH_REPORT.md
  const reportLines: string[] = [
    `# Graph Report - Bali Adventours Codebase (${data.graph.generated_at.slice(0, 10)})`,
    ``,
    `## Corpus Check`,
    `- **Total Source Files Indexed**: ${data.graph.total_files}`,
    `- **Total Lines of Code**: ${data.graph.total_lines.toLocaleString()}`,
    `- **Total Graph Nodes**: ${data.nodes.length} (${data.nodes.filter(n => n.node_kind === 'component').length} components, ${data.nodes.filter(n => n.node_kind === 'function').length} functions, ${data.nodes.filter(n => n.node_kind === 'interface').length} interfaces, ${collectionNodes.length} Firestore collections)`,
    `- **Total Graph Edges**: ${data.links.length} (100% AST-extracted with exact \`L<start>-L<end>\` line spans)`,
    ``,
    `## Summary`,
    `- **Token Reduction Strategy**: Instead of scanning multi-thousand-line files like \`src/pages/Admin.tsx\` or \`src/pages/Checkout.tsx\`, read this report or \`graphify-out/wiki/index.md\` to jump directly to exact \`L<start>-L<end>\` line ranges.`,
    `- **Product Verticals**: Supports 5 full-stack sellable product categories: **Tours** (\`tours\`), **Activities** (\`activities\`), **Meals** (\`meals\`), **Rentals** (\`rentals\`), and **Merchandise** (\`merchandise\`), all synced to \`Checkout.tsx\`, \`InventoryManager.tsx\`, and the double-entry accounting ledger (\`PluginContext.tsx\`).`,
    ``,
    `## God Nodes (Most Connected Abstractions)`,
    ...godNodes.map(
      (n, idx) =>
        `${idx + 1}. \`${n.label}\` (${n.node_kind}) — **${n.degree} connections** | \`${n.source_file}\` ${n.source_location ? `\`${n.source_location}\`` : ''}`
    ),
    ``,
    `## Community Hubs`,
    ...Object.entries(COMMUNITY_MAP).map(([cid, cname]) => {
      const members = data.nodes.filter(n => n.community === Number(cid));
      const filesInComm = members.filter(n => n.node_kind === 'file');
      return `### Community ${cid}: ${cname} (${members.length} nodes, ${filesInComm.length} files)\n` +
        filesInComm
          .slice(0, 12)
          .map(f => `- \`${f.source_file}\` (${f.source_location}, ${f.degree} edges)`)
          .join('\n');
    }),
    ``,
    `## Firestore Collections & Data Flow`,
    ...collectionNodes.map(c => {
      const incoming = data.links.filter(l => l.target === c.id);
      const writers = incoming.filter(l => l.relation === 'writes_collection').map(l => `${l.source_file}:${l.source_location}`);
      const readers = incoming.filter(l => l.relation === 'reads_collection').map(l => `${l.source_file}:${l.source_location}`);
      return `- **\`${c.label.replace('firestore:', '')}\`** (${incoming.length} refs) — Writes: [${writers.slice(0, 4).join(', ') || 'none'}] | Reads: [${readers.slice(0, 4).join(', ') || 'none'}]`;
    }),
    ``,
    `## Fast Line-Range Index for Large Files`,
    ...adminComponents.slice(0, 40).map(
      c => `- \`${c.label}\` (${c.node_kind}, ${c.lines || 0} lines) -> \`${c.source_file}\` **\`${c.source_location}\`**`
    ),
  ];

  fs.writeFileSync(path.join(outDir, 'GRAPH_REPORT.md'), reportLines.join('\n'), 'utf8');

  // 4. Write wiki/index.md & domain wiki pages
  const wikiIndex = [
    `# Graphify Knowledge Wiki — Index`,
    ``,
    `> **Agent Navigation Rule**: Read this index and the linked domain maps before opening raw source files. Every symbol below includes its exact \`L<start>-L<end>\` line range so you can call \`view_file\` with precise \`StartLine\` and \`EndLine\`.`,
    ``,
    `## Domain Articles`,
    `- [Architecture & Entry Points](architecture.md) — Server routes, routing table (\`src/App.tsx\`), and global types (\`src/types.ts\`).`,
    `- [Public Catalog & Checkout Flow](public-catalog-checkout.md) — Tours, Activities, Meals, Rentals, Merchandise pages, Header navigation, and unified Checkout & Accounting sync.`,
    `- [Admin Dashboard & Inventory Manager](admin-modules.md) — Exact line map of \`src/pages/Admin.tsx\`, \`InventoryManager.tsx\`, \`GeneralSettings.tsx\`, and Enterprise Plugins.`,
    `- [Firestore Collections & Security Rules](firestore-collections.md) — Every Firestore collection, reader/writer locations, and schema references.`,
    ``,
    `## Quick File Directory (${data.graph.total_files} files, ${data.graph.total_lines.toLocaleString()} lines)`,
    ...data.nodes
      .filter(n => n.node_kind === 'file')
      .sort((a, b) => (b.lines || 0) - (a.lines || 0))
      .map(f => `- \`${f.source_file}\` — **${f.lines} lines** (${f.community_name})`),
  ];
  fs.writeFileSync(path.join(wikiDir, 'index.md'), wikiIndex.join('\n'), 'utf8');

  // wiki/architecture.md
  const archNodes = data.nodes.filter(n => ['server.ts', 'src/App.tsx', 'src/types.ts', 'src/lib/SettingsContext.tsx'].includes(n.source_file));
  fs.writeFileSync(
    path.join(wikiDir, 'architecture.md'),
    [
      `# Architecture, Types & Entry Points`,
      ``,
      `## Symbols & Exact Line Numbers`,
      ...archNodes.map(n => `- **\`${n.label}\`** (${n.node_kind}) — \`${n.source_file}\` \`${n.source_location}\``),
    ].join('\n'),
    'utf8'
  );

  // wiki/public-catalog-checkout.md
  const catalogNodes = data.nodes.filter(n => n.community === 1 || n.community === 2 || n.source_file === 'src/components/Header.tsx');
  fs.writeFileSync(
    path.join(wikiDir, 'public-catalog-checkout.md'),
    [
      `# Public Storefront, 5-Category Catalog & Checkout`,
      ``,
      `## Storefront & Checkout Symbols`,
      ...catalogNodes.map(n => `- **\`${n.label}\`** (${n.node_kind}) — \`${n.source_file}\` \`${n.source_location}\``),
    ].join('\n'),
    'utf8'
  );

  // wiki/admin-modules.md
  const adminNodes = data.nodes.filter(n => n.community === 3 || n.community === 4);
  fs.writeFileSync(
    path.join(wikiDir, 'admin-modules.md'),
    [
      `# Admin Dashboard, Inventory Manager & Enterprise Plugins`,
      ``,
      `## Exact Component & Function Line Map`,
      ...adminNodes.map(n => `- **\`${n.label}\`** (${n.node_kind}, ${n.lines || 0}L) — \`${n.source_file}\` \`${n.source_location}\``),
    ].join('\n'),
    'utf8'
  );

  // wiki/firestore-collections.md
  fs.writeFileSync(
    path.join(wikiDir, 'firestore-collections.md'),
    [
      `# Firestore Collections & Readers/Writers`,
      ``,
      ...collectionNodes.map(c => {
        const edges = data.links.filter(l => l.target === c.id);
        return (
          `## \`${c.label.replace('firestore:', '')}\` (${edges.length} operations)\n` +
          edges.map(e => `- **${e.relation}** in \`${e.source_file}\` at \`${e.source_location}\` (by \`${e.source}\`)`).join('\n')
        );
      }),
    ].join('\n\n'),
    'utf8'
  );

  // 5. Write interactive graph.html
  const html = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <title>Graphify — Bali Adventours Knowledge Graph</title>
  <style>
    body { margin: 0; font-family: 'DM Sans', system-ui, sans-serif; background: #0f172a; color: #f8fafc; display: flex; height: 100vh; overflow: hidden; }
    #sidebar { width: 360px; background: #1e293b; border-right: 1px solid #334155; padding: 20px; overflow-y: auto; }
    #main { flex: 1; padding: 24px; overflow-y: auto; }
    h1 { font-size: 18px; margin: 0 0 8px; color: #38bdf8; }
    .stat { font-size: 13px; color: #94a3b8; margin-bottom: 16px; }
    input { width: 100%; padding: 10px 12px; border-radius: 8px; border: 1px solid #475569; background: #0f172a; color: #fff; margin-bottom: 16px; box-sizing: border-box; }
    .node-card { background: #1e293b; border: 1px solid #334155; border-radius: 10px; padding: 12px 16px; margin-bottom: 10px; }
    .badge { display: inline-block; padding: 2px 8px; border-radius: 999px; font-size: 11px; font-weight: 700; background: #0284c7; color: #fff; margin-right: 6px; }
    .loc { font-family: monospace; color: #fbbf24; font-size: 12px; }
  </style>
</head>
<body>
  <div id="sidebar">
    <h1>Graphify Knowledge Graph</h1>
    <div class="stat">${data.nodes.length} nodes · ${data.links.length} edges · ${data.graph.total_files} files</div>
    <input id="q" placeholder="Filter nodes, files, or collections..." oninput="render()" />
    <div id="comm-list"></div>
  </div>
  <div id="main">
    <div id="results"></div>
  </div>
  <script>
    const DATA = ${JSON.stringify({ nodes: data.nodes, links: data.links })};
    function render() {
      const q = (document.getElementById('q').value || '').toLowerCase();
      const filtered = DATA.nodes.filter(n => !q || n.label.toLowerCase().includes(q) || n.source_file.toLowerCase().includes(q));
      document.getElementById('results').innerHTML = filtered.slice(0, 100).map(n => \`
        <div class="node-card">
          <span class="badge">\${n.node_kind}</span>
          <strong>\${n.label}</strong>
          <div class="loc">\${n.source_file} \${n.source_location || ''} · Degree: \${n.degree || 0} · \${n.community_name}</div>
        </div>
      \`).join('');
    }
    render();
  </script>
</body>
</html>`;
  fs.writeFileSync(path.join(outDir, 'graph.html'), html, 'utf8');
}

function loadOrBuildGraph(rootDir: string): GraphData {
  const graphPath = path.join(rootDir, 'graphify-out', 'graph.json');
  if (fs.existsSync(graphPath)) {
    return JSON.parse(fs.readFileSync(graphPath, 'utf8')) as GraphData;
  }
  const data = buildGraph(rootDir);
  generateArtifacts(rootDir, data);
  return data;
}

function runCli() {
  const args = process.argv.slice(2);
  const cmd = args[0] || 'extract';
  const rootDir = process.cwd();

  if (cmd === 'extract' || cmd === 'update' || cmd === '.') {
    const t0 = Date.now();
    const data = buildGraph(rootDir);
    generateArtifacts(rootDir, data);
    const elapsed = ((Date.now() - t0) / 1000).toFixed(2);
    console.log(
      `[graphify] Built knowledge graph in ${elapsed}s: ${data.nodes.length} nodes, ${data.links.length} edges across ${data.graph.total_files} files (${data.graph.total_lines.toLocaleString()} lines).`
    );
    console.log(`[graphify] Outputs written to graphify-out/ (graph.json, GRAPH_REPORT.md, wiki/index.md, graph.html)`);
    return;
  }

  if (cmd === 'query') {
    const q = args.slice(1).filter(a => !a.startsWith('-')).join(' ').toLowerCase();
    const data = loadOrBuildGraph(rootDir);
    const terms = q.split(/\s+/).filter(Boolean);
    const scored = data.nodes
      .map(n => {
        const hay = `${n.label} ${n.source_file} ${n.node_kind} ${n.community_name}`.toLowerCase();
        const hits = terms.filter(t => hay.includes(t)).length;
        return { node: n, score: hits * 10 + (n.degree || 0) * 0.2 };
      })
      .filter(x => x.score > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, 15);

    console.log(`=== Graphify Subgraph Query: "${q}" ===`);
    for (const { node } of scored) {
      console.log(`- [${node.node_kind}] ${node.label} (${node.source_file} ${node.source_location || ''}) [Community: ${node.community_name}]`);
      const edges = data.links.filter(l => l.source === node.id || l.target === node.id).slice(0, 5);
      for (const e of edges) {
        console.log(`    ${e.source} --(${e.relation})--> ${e.target} @ ${e.source_location || ''}`);
      }
    }
    return;
  }

  if (cmd === 'explain') {
    const target = args[1] || '';
    const data = loadOrBuildGraph(rootDir);
    const match = data.nodes.find(
      n => n.label.toLowerCase() === target.toLowerCase() || n.id.toLowerCase().includes(target.toLowerCase())
    );
    if (!match) {
      console.log(`No node matching "${target}" found.`);
      return;
    }
    console.log(`=== Explain: ${match.label} (${match.node_kind}) ===`);
    console.log(`File: ${match.source_file} (${match.source_location || 'N/A'})`);
    console.log(`Community: ${match.community_name}`);
    const inbound = data.links.filter(l => l.target === match.id);
    const outbound = data.links.filter(l => l.source === match.id);
    console.log(`Inbound edges (${inbound.length}):`);
    inbound.slice(0, 15).forEach(e => console.log(`  <- ${e.source} [${e.relation}] (${e.source_file} ${e.source_location || ''})`));
    console.log(`Outbound edges (${outbound.length}):`);
    outbound.slice(0, 15).forEach(e => console.log(`  -> ${e.target} [${e.relation}] (${e.source_file} ${e.source_location || ''})`));
    return;
  }

  if (cmd === 'path') {
    const a = (args[1] || '').toLowerCase();
    const b = (args[2] || '').toLowerCase();
    const data = loadOrBuildGraph(rootDir);
    const start = data.nodes.find(n => n.label.toLowerCase().includes(a) || n.id.toLowerCase().includes(a));
    const end = data.nodes.find(n => n.label.toLowerCase().includes(b) || n.id.toLowerCase().includes(b));
    if (!start || !end) {
      console.log(`Could not find start (${a}) or end (${b}) node.`);
      return;
    }
    // BFS shortest path (undirected over links)
    const queue: string[][] = [[start.id]];
    const visited = new Set<string>([start.id]);
    while (queue.length > 0) {
      const p = queue.shift()!;
      const curr = p[p.length - 1];
      if (curr === end.id) {
        console.log(`Shortest path (${p.length - 1} hops):`);
        console.log(p.join('  -->  '));
        return;
      }
      if (p.length > 6) continue;
      for (const l of data.links) {
        const next = l.source === curr ? l.target : l.target === curr ? l.source : null;
        if (next && !visited.has(next)) {
          visited.add(next);
          queue.push([...p, next]);
        }
      }
    }
    console.log(`No path found between ${start.label} and ${end.label} within 6 hops.`);
    return;
  }

  if (cmd === 'benchmark') {
    const data = loadOrBuildGraph(rootDir);
    const rawBytes = data.nodes
      .filter(n => n.node_kind === 'file')
      .reduce((sum, n) => {
        const p = path.join(rootDir, n.source_file);
        return sum + (fs.existsSync(p) ? fs.statSync(p).size : 0);
      }, 0);
    const reportBytes = fs.statSync(path.join(rootDir, 'graphify-out', 'GRAPH_REPORT.md')).size;
    const ratio = (rawBytes / Math.max(1, reportBytes)).toFixed(1);
    console.log(`=== Graphify Token Benchmark ===`);
    console.log(`Raw Corpus Size: ${(rawBytes / 1024).toFixed(1)} KB (~${Math.round(rawBytes / 4).toLocaleString()} tokens)`);
    console.log(`GRAPH_REPORT.md Size: ${(reportBytes / 1024).toFixed(1)} KB (~${Math.round(reportBytes / 4).toLocaleString()} tokens)`);
    console.log(`Compression Ratio: ${ratio}x fewer tokens per architectural query!`);
    return;
  }
}

runCli();
