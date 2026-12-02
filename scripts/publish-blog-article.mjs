#!/usr/bin/env node
/**
 * 一键发布 Markdown 文章到个人博客（digital-studio）
 *
 * 支持两种模式：
 * 1. 交互模式（--interactive，供 macOS Finder 右键「快速操作」调用）
 *    通过系统原生弹窗依次确认标题、英文 Slug、站内首发/公众号同步、研究领域、文章类型、标签与封面图，
 *    自动完成图片转 WebP、正文清洗、更新 src/data/writing.json、执行 pnpm check && pnpm build，
 *    并在校验通过后自动 git commit && git push。
 * 2. 命令行模式（适合终端批量或自动化调用）
 *    示例：
 *    node scripts/publish-blog-article.mjs /path/to/article.md \
 *      --slug my-post --topic maker --type project --tags "Agent,Tigerose"
 */

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DEFAULT_REPO_ROOT = path.resolve(__dirname, '..');
const LOG_FILE = '/tmp/publish-blog-article.log';

const TOPICS = [
  { id: 'maker', label: 'Agent 工具与个人创造' },
  { id: 'governance', label: '企业 Agent 架构与治理' },
  { id: 'manufacturing', label: '制造业 AI 实践' },
  { id: 'knowledge', label: '企业知识与数据资产' },
  { id: 'strategy', label: '企业 AI 战略与商业化' },
  { id: 'models', label: 'AI 模型与决策系统' },
];

const TYPES = [
  { id: 'project', label: '项目手记' },
  { id: 'practice', label: '实践复盘' },
  { id: 'research', label: '技术研究' },
  { id: 'method', label: '方法论' },
  { id: 'tutorial', label: '实操教程' },
  { id: 'industry', label: '行业观察' },
  { id: 'explainer', label: '科普解读' },
];

const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const WECHAT_URL_RE = /^https:\/\/mp\.weixin\.qq\.com\/s\/([A-Za-z0-9_-]+)(?:[?#].*)?$/;

function appendLog(line) {
  const ts = new Date().toISOString();
  const msg = `[${ts}] ${line}\n`;
  try {
    fs.appendFileSync(LOG_FILE, msg, 'utf8');
  } catch {
    // 忽略日志写入失败
  }
}

function logInfo(msg) {
  appendLog(`INFO  ${msg}`);
  console.log(msg);
}

function logError(msg) {
  appendLog(`ERROR ${msg}`);
  console.error(msg);
}

function commandExists(cmd) {
  try {
    execFileSync('which', [cmd], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

function escapeAppleScriptString(str) {
  return String(str ?? '')
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/\r?\n/g, '\\n');
}

function runAppleScript(script) {
  return execFileSync('osascript', ['-e', script], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

function notify(title, message, sound = 'Glass') {
  if (process.platform !== 'darwin') return;
  try {
    const t = escapeAppleScriptString(title);
    const m = escapeAppleScriptString(message);
    const s = escapeAppleScriptString(sound);
    runAppleScript(`display notification "${m}" with title "${t}" sound name "${s}"`);
  } catch (err) {
    appendLog(`WARN  notify failed: ${err.message}`);
  }
}

function showAlert(title, message) {
  if (process.platform !== 'darwin') return;
  try {
    const t = escapeAppleScriptString(title);
    const m = escapeAppleScriptString(message);
    runAppleScript(`display alert "${t}" message "${m}" as critical`);
  } catch {
    // 用户关闭弹窗忽略
  }
}

function promptText(prompt, defaultAnswer = '', title = '发布到个人博客') {
  const p = escapeAppleScriptString(prompt);
  const d = escapeAppleScriptString(defaultAnswer);
  const t = escapeAppleScriptString(title);
  const script = `text returned of (display dialog "${p}" default answer "${d}" with title "${t}" buttons {"取消", "下一步"} default button "下一步")`;
  try {
    return runAppleScript(script);
  } catch (err) {
    if (String(err.stderr || err.message).includes('-128')) {
      const cancelErr = new Error('USER_CANCELLED');
      cancelErr.code = 'USER_CANCELLED';
      throw cancelErr;
    }
    throw err;
  }
}

function promptChooseFromList(prompt, items, defaultItem, title = '发布到个人博客') {
  const p = escapeAppleScriptString(prompt);
  const t = escapeAppleScriptString(title);
  const listLiteral = items.map((item) => `"${escapeAppleScriptString(item)}"`).join(', ');
  const defLiteral = defaultItem ? `default items {"${escapeAppleScriptString(defaultItem)}"}` : '';
  const script = `
set chosen to choose from list {${listLiteral}} with title "${t}" with prompt "${p}" ${defLiteral} OK button name "确认" cancel button name "取消"
if chosen is false then
  error number -128
end if
return item 1 of chosen
`;
  try {
    return runAppleScript(script);
  } catch (err) {
    if (String(err.stderr || err.message).includes('-128')) {
      const cancelErr = new Error('USER_CANCELLED');
      cancelErr.code = 'USER_CANCELLED';
      throw cancelErr;
    }
    throw err;
  }
}

function getLocalDateString(date = new Date()) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function parseFrontmatter(raw) {
  const normalized = raw.replace(/\r\n/g, '\n');
  const match = normalized.match(/^---\n([\s\S]*?)\n---\n?/);
  if (!match) return { frontmatter: {}, content: normalized };
  const fm = {};
  for (const line of match[1].split('\n')) {
    const kv = line.match(/^([A-Za-z0-9_-]+):\s*(.*)$/);
    if (!kv) continue;
    const key = kv[1].trim();
    const val = kv[2].trim().replace(/^['"]|['"]$/g, '');
    fm[key] = val;
  }
  return { frontmatter: fm, content: normalized.slice(match[0].length) };
}

function cleanFilenameTitle(filePath) {
  const base = path.basename(filePath, path.extname(filePath));
  return base.replace(/[_-]v\d+(?:\.\d+)*$/i, '').trim();
}

function extractTitleAndStripH1(content, fallbackTitle) {
  const lines = content.split('\n');
  let firstNonEmpty = 0;
  while (firstNonEmpty < lines.length && lines[firstNonEmpty].trim() === '') {
    firstNonEmpty++;
  }
  const h1Match = lines[firstNonEmpty]?.match(/^#\s+(.+?)\s*$/);
  if (h1Match) {
    const title = h1Match[1].trim();
    const remaining = lines.slice(firstNonEmpty + 1);
    while (remaining.length > 0 && remaining[0].trim() === '') {
      remaining.shift();
    }
    return { title, body: remaining.join('\n') };
  }
  return { title: fallbackTitle, body: lines.slice(firstNonEmpty).join('\n') };
}

function suggestSlug(title, filePath, dateStr) {
  const asciiWords = `${title} ${path.basename(filePath, path.extname(filePath))}`
    .toLowerCase()
    .replace(/v\d+(?:\.\d+)*/g, ' ')
    .match(/[a-z][a-z0-9]{1,}/g);
  if (asciiWords && asciiWords.length > 0) {
    const unique = [...new Set(asciiWords)].slice(0, 4);
    const candidate = unique.join('-').replace(/[^a-z0-9-]/g, '');
    if (SLUG_RE.test(candidate)) return candidate;
  }
  return `post-${dateStr.replace(/-/g, '')}`;
}

function isLocalRelativeAsset(url) {
  const trimmed = url.trim();
  if (!trimmed) return false;
  if (/^(https?:|mailto:|data:|#)/i.test(trimmed)) return false;
  if (trimmed.startsWith('/')) return false;
  return true;
}

function parseMarkdownImageTarget(rawTarget) {
  const trimmed = rawTarget.trim();
  if (trimmed.startsWith('<')) {
    const end = trimmed.indexOf('>');
    if (end !== -1) {
      return {
        rawUrl: trimmed.slice(1, end),
        suffix: trimmed.slice(end + 1),
      };
    }
  }
  const match = trimmed.match(/^(\S+)([\s\S]*)$/);
  if (!match) return { rawUrl: trimmed, suffix: '' };
  return { rawUrl: match[1], suffix: match[2] };
}

function collectLocalImages(body, sourceDir) {
  const found = [];
  const seen = new Map();

  const register = (rawUrl, alt) => {
    if (!isLocalRelativeAsset(rawUrl)) return;
    let decoded = rawUrl;
    try {
      decoded = decodeURIComponent(rawUrl);
    } catch {
      decoded = rawUrl;
    }
    const cleanRel = decoded.split(/[?#]/)[0];
    const absPath = path.resolve(sourceDir, cleanRel);
    if (!fs.existsSync(absPath) || !fs.statSync(absPath).isFile()) {
      logInfo(`WARN: 未找到本地图片，跳过转换：${rawUrl} (${absPath})`);
      return;
    }
    if (!seen.has(absPath)) {
      const item = { rawUrl, absPath, alt: (alt || '').trim() };
      seen.set(absPath, item);
      found.push(item);
    }
  };

  // Markdown 图片语法 ![alt](target)
  const mdImgRe = /!\[([^\]]*)\]\(([^)\n]+)\)/g;
  for (const match of body.matchAll(mdImgRe)) {
    const alt = match[1];
    const { rawUrl } = parseMarkdownImageTarget(match[2]);
    register(rawUrl, alt);
  }

  // HTML <img src="..." alt="...">
  const htmlImgRe = /<img\b[^>]*\bsrc=["']([^"']+)["'][^>]*>/gi;
  for (const match of body.matchAll(htmlImgRe)) {
    const rawUrl = match[1];
    const altMatch = match[0].match(/\balt=["']([^"']*)["']/i);
    register(rawUrl, altMatch ? altMatch[1] : '');
  }

  return found;
}

function sanitizeImageBaseName(name) {
  const cleaned = name
    .normalize('NFKC')
    .replace(/\s+/g, '-')
    .replace(/[^a-zA-Z0-9._-]/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');
  return cleaned || 'image';
}

function convertAndCopyImages(images, targetDir, publicBaseUrl) {
  if (images.length === 0) return new Map();
  fs.mkdirSync(targetDir, { recursive: true });

  const hasCwebp = commandExists('cwebp');
  const hasGif2webp = commandExists('gif2webp');
  const usedNames = new Set();
  const mapping = new Map(); // absPath -> { publicPath, alt, targetAbsPath }

  images.forEach((img, index) => {
    const ext = path.extname(img.absPath).toLowerCase();
    const rawStem = path.basename(img.absPath, ext);
    let stem = sanitizeImageBaseName(rawStem);
    if (stem === 'image') {
      stem = String(index + 1).padStart(2, '0');
    }
    let uniqueStem = stem;
    let suffixNum = 2;
    while (usedNames.has(uniqueStem)) {
      uniqueStem = `${stem}-${suffixNum++}`;
    }
    usedNames.add(uniqueStem);

    let finalFileName = `${uniqueStem}${ext}`;
    let finalAbsPath = path.join(targetDir, finalFileName);

    if (['.jpg', '.jpeg', '.png', '.tif', '.tiff', '.bmp'].includes(ext) && hasCwebp) {
      const webpName = `${uniqueStem}.webp`;
      const webpAbs = path.join(targetDir, webpName);
      try {
        execFileSync('cwebp', ['-q', '82', img.absPath, '-o', webpAbs], { stdio: 'pipe' });
        finalFileName = webpName;
        finalAbsPath = webpAbs;
      } catch (err) {
        appendLog(`WARN  cwebp failed for ${img.absPath}: ${err.message}; fallback to copy`);
        fs.copyFileSync(img.absPath, finalAbsPath);
      }
    } else if (ext === '.gif' && hasGif2webp) {
      const webpName = `${uniqueStem}.webp`;
      const webpAbs = path.join(targetDir, webpName);
      try {
        execFileSync('gif2webp', ['-lossy', '-q', '80', '-m', '6', img.absPath, '-o', webpAbs], { stdio: 'pipe' });
        const origSize = fs.statSync(img.absPath).size;
        const webpSize = fs.statSync(webpAbs).size;
        if (webpSize <= origSize * 1.15) {
          finalFileName = webpName;
          finalAbsPath = webpAbs;
        } else {
          fs.unlinkSync(webpAbs);
          fs.copyFileSync(img.absPath, finalAbsPath);
        }
      } catch (err) {
        appendLog(`WARN  gif2webp failed for ${img.absPath}: ${err.message}; fallback to copy`);
        fs.copyFileSync(img.absPath, finalAbsPath);
      }
    } else {
      fs.copyFileSync(img.absPath, finalAbsPath);
    }

    mapping.set(img.absPath, {
      publicPath: `${publicBaseUrl}/${finalFileName}`,
      alt: img.alt,
      targetAbsPath: finalAbsPath,
      fileName: finalFileName,
    });
  });

  return mapping;
}

function rewriteImagePaths(body, sourceDir, imageMap) {
  if (imageMap.size === 0) return body;

  const resolveMapped = (rawUrl) => {
    if (!isLocalRelativeAsset(rawUrl)) return null;
    let decoded = rawUrl;
    try {
      decoded = decodeURIComponent(rawUrl);
    } catch {
      decoded = rawUrl;
    }
    const cleanRel = decoded.split(/[?#]/)[0];
    const absPath = path.resolve(sourceDir, cleanRel);
    return imageMap.get(absPath)?.publicPath ?? null;
  };

  let next = body.replace(/!\[([^\]]*)\]\(([^)\n]+)\)/g, (full, alt, rawTarget) => {
    const { rawUrl, suffix } = parseMarkdownImageTarget(rawTarget);
    const mapped = resolveMapped(rawUrl);
    if (!mapped) return full;
    return `![${alt}](${mapped}${suffix})`;
  });

  next = next.replace(/(<img\b[^>]*\bsrc=["'])([^"']+)(["'][^>]*>)/gi, (full, pre, rawUrl, post) => {
    const mapped = resolveMapped(rawUrl);
    if (!mapped) return full;
    return `${pre}${mapped}${post}`;
  });

  return next;
}

function parseCliArgs(argv) {
  const args = {
    files: [],
    repo: DEFAULT_REPO_ROOT,
    interactive: false,
    dryRun: false,
    noBuild: false,
    noGit: false,
    noCover: false,
    slug: '',
    title: '',
    topic: '',
    type: '',
    tags: '',
    excerpt: '',
    sourceUrl: '',
    publishedAt: '',
    coverIndex: 0,
  };

  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token === '--interactive' || token === '-i') args.interactive = true;
    else if (token === '--dry-run') args.dryRun = true;
    else if (token === '--no-build') args.noBuild = true;
    else if (token === '--no-git') args.noGit = true;
    else if (token === '--no-cover') args.noCover = true;
    else if (token === '--repo') args.repo = path.resolve(argv[++i]);
    else if (token === '--slug') args.slug = argv[++i] ?? '';
    else if (token === '--title') args.title = argv[++i] ?? '';
    else if (token === '--topic') args.topic = argv[++i] ?? '';
    else if (token === '--type') args.type = argv[++i] ?? '';
    else if (token === '--tags') args.tags = argv[++i] ?? '';
    else if (token === '--excerpt') args.excerpt = argv[++i] ?? '';
    else if (token === '--source-url') args.sourceUrl = argv[++i] ?? '';
    else if (token === '--date') args.publishedAt = argv[++i] ?? '';
    else if (token === '--cover-index') args.coverIndex = Number(argv[++i] ?? 0);
    else if (token === '--help' || token === '-h') {
      console.log(`用法: node scripts/publish-blog-article.mjs <markdown文件> [选项]

选项:
  -i, --interactive      使用 macOS 原生弹窗交互填写文章信息（供 Finder 快速操作调用）
  --repo <dir>           博客仓库路径（默认：当前脚本所在仓库）
  --slug <slug>          文章英文路径（如 tigerose-multi-agent）
  --title <title>        覆盖文章标题
  --topic <id>           研究领域 (${TOPICS.map((t) => t.id).join('|')})
  --type <id>            文章类型 (${TYPES.map((t) => t.id).join('|')})
  --tags "标签1,标签2"   标签列表（逗号分隔）
  --excerpt <text>       文章摘要
  --source-url <url>     公众号原文链接（省略则标注为「站内首发」）
  --date YYYY-MM-DD      发布日期（默认今天）
  --cover-index <n>      选择第 n 张图片作封面（0 开始，默认 0）
  --no-cover             不设置封面图
  --no-build             跳过 pnpm check && pnpm build
  --no-git               跳过 git commit && git push
  --dry-run              仅预览解析结果，不写入任何文件`);
      process.exit(0);
    } else if (!token.startsWith('-')) {
      args.files.push(token);
    } else {
      throw new Error(`未知参数: ${token}`);
    }
  }
  return args;
}

function runCommandInRepo(cmd, cmdArgs, cwd, extraEnv = {}) {
  logInfo(`$ ${cmd} ${cmdArgs.join(' ')}`);
  const out = execFileSync(cmd, cmdArgs, {
    cwd,
    env: { ...process.env, ...extraEnv },
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  if (out.trim()) appendLog(out.trim());
  return out;
}

function pushWithGithubSsh443Fallback(repoRoot) {
  let remoteUrl = '';
  try {
    remoteUrl = execFileSync('git', ['remote', 'get-url', 'origin'], {
      cwd: repoRoot,
      encoding: 'utf8',
    }).trim();
  } catch {
    remoteUrl = '';
  }
  const isGithubSsh = /^git@github\.com:|^ssh:\/\/git@github\.com/i.test(remoteUrl);
  const attempts = [
    { label: '默认推送', env: {} },
    ...(isGithubSsh
      ? [
          {
            label: 'GitHub SSH 443 端口直连',
            env: {
              GIT_SSH_COMMAND: 'ssh -o HostName=ssh.github.com -o Port=443 -o StrictHostKeyChecking=accept-new -o ConnectTimeout=15',
            },
          },
          {
            label: 'GitHub SSH 443 端口经本地代理 127.0.0.1:7897',
            env: {
              GIT_SSH_COMMAND: 'ssh -o HostName=ssh.github.com -o Port=443 -o StrictHostKeyChecking=accept-new -o ConnectTimeout=15 -o ProxyCommand="nc -X 5 -x 127.0.0.1:7897 %h %p"',
            },
          },
        ]
      : []),
  ];

  let lastErr;
  for (let i = 0; i < attempts.length; i++) {
    const { label, env } = attempts[i];
    try {
      if (i > 0) logInfo(`重试推送（${label}）...`);
      runCommandInRepo('git', ['push'], repoRoot, env);
      return;
    } catch (err) {
      lastErr = err;
      const stderr = String(err.stderr || err.message || '');
      const isNetworkErr = /port 22|port 443|Connection closed|Connection reset|Operation timed out|Could not read from remote repository/i.test(stderr);
      if (!isNetworkErr) throw err;
    }
  }
  throw lastErr;
}

function collectMetadataInteractive({ defaultTitle, defaultSlug, images, existingEntries }) {
  const title = promptText('1/6 请确认文章标题：', defaultTitle).trim();
  if (!title) throw new Error('文章标题不能为空');

  let slug = defaultSlug;
  while (true) {
    slug = promptText(
      '2/6 请输入英文 Slug（仅小写字母、数字和短横线，将生成 /writing/<slug>/）：',
      slug,
    )
      .trim()
      .toLowerCase();
    if (SLUG_RE.test(slug)) break;
    showAlert('Slug 格式不正确', `「${slug}」必须仅包含小写字母、数字和短横线（例如：agent-harness-notes）。`);
  }

  const existing = existingEntries.find((e) => e.localSlug === slug || e.id === slug);

  const channelChoice = promptChooseFromList(
    '3/6 请选择发布方式：',
    ['站内首发（不挂公众号链接）', '公众号同步（需要填写原文链接）'],
    existing?.sourceUrl ? '公众号同步（需要填写原文链接）' : '站内首发（不挂公众号链接）',
  );

  let sourceUrl = '';
  let wechatId = '';
  if (channelChoice.startsWith('公众号同步')) {
    while (true) {
      sourceUrl = promptText(
        '请输入微信公众号文章链接（https://mp.weixin.qq.com/s/...）：',
        existing?.sourceUrl || 'https://mp.weixin.qq.com/s/',
      ).trim();
      const m = sourceUrl.match(WECHAT_URL_RE);
      if (m) {
        wechatId = m[1];
        sourceUrl = `https://mp.weixin.qq.com/s/${wechatId}`;
        break;
      }
      showAlert('公众号链接格式不正确', '链接需形如 https://mp.weixin.qq.com/s/xxxxxxxx');
    }
  }

  const topicChoices = TOPICS.map((t) => `${t.id}｜${t.label}`);
  const defaultTopicChoice =
    topicChoices.find((c) => c.startsWith(`${existing?.topic || 'maker'}｜`)) || topicChoices[0];
  const topicPicked = promptChooseFromList('4/6 请选择研究领域：', topicChoices, defaultTopicChoice);
  const topic = topicPicked.split('｜')[0];

  const typeChoices = TYPES.map((t) => `${t.id}｜${t.label}`);
  const defaultTypeChoice =
    typeChoices.find((c) => c.startsWith(`${existing?.type || 'project'}｜`)) || typeChoices[0];
  const typePicked = promptChooseFromList('5/6 请选择文章类型：', typeChoices, defaultTypeChoice);
  const type = typePicked.split('｜')[0];

  const tagsInput = promptText(
    '6/6 请输入标签（用逗号分隔，可留空）：',
    existing?.tags?.join(', ') || '',
  );
  const tags = tagsInput
    .split(/[,，、]+/)
    .map((s) => s.trim())
    .filter(Boolean);

  let coverIndex = -1;
  if (images.length === 1) {
    coverIndex = 0;
  } else if (images.length > 1) {
    const imgChoices = [
      ...images.map((img, idx) => `${idx + 1}. ${path.basename(img.absPath)}${img.alt ? `（${img.alt.slice(0, 20)}）` : ''}`),
      '不设置封面图',
    ];
    const picked = promptChooseFromList('请选择封面图（默认第 1 张）：', imgChoices, imgChoices[0]);
    if (picked !== '不设置封面图') {
      coverIndex = Number(picked.split('.')[0]) - 1;
    }
  }

  return { title, slug, sourceUrl, wechatId, topic, type, tags, excerpt: existing?.excerpt || '', coverIndex };
}

function publishOneFile(filePath, opts) {
  const absSource = path.resolve(filePath);
  if (!fs.existsSync(absSource) || !fs.statSync(absSource).isFile()) {
    throw new Error(`文件不存在：${absSource}`);
  }
  const ext = path.extname(absSource).toLowerCase();
  if (!['.md', '.markdown'].includes(ext)) {
    throw new Error(`仅支持 Markdown (.md) 文件，已跳过：${path.basename(absSource)}`);
  }

  const repoRoot = opts.repo;
  const writingJsonPath = path.join(repoRoot, 'src/data/writing.json');
  const writingContentDir = path.join(repoRoot, 'src/content/writing');
  const writingImageRoot = path.join(repoRoot, 'public/images/writing/articles');

  if (!fs.existsSync(writingJsonPath)) {
    throw new Error(`未找到博客数据文件：${writingJsonPath}`);
  }

  const rawMarkdown = fs.readFileSync(absSource, 'utf8');
  const { frontmatter, content } = parseFrontmatter(rawMarkdown);
  const fallbackTitle = frontmatter.title || cleanFilenameTitle(absSource);
  const { title: extractedTitle, body: strippedBody } = extractTitleAndStripH1(content, fallbackTitle);

  const sourceDir = path.dirname(absSource);
  const localImages = collectLocalImages(strippedBody, sourceDir);
  const existingEntries = JSON.parse(fs.readFileSync(writingJsonPath, 'utf8'));
  const publishedAt = opts.publishedAt || getLocalDateString();

  let meta;
  if (opts.interactive) {
    meta = collectMetadataInteractive({
      defaultTitle: opts.title || extractedTitle,
      defaultSlug: opts.slug || suggestSlug(extractedTitle, absSource, publishedAt),
      images: localImages,
      existingEntries,
    });
  } else {
    const title = (opts.title || extractedTitle).trim();
    const slug = (opts.slug || suggestSlug(title, absSource, publishedAt)).trim().toLowerCase();
    if (!SLUG_RE.test(slug)) {
      throw new Error(`无效的 slug：${slug}（仅允许小写字母、数字和短横线）`);
    }
    let sourceUrl = opts.sourceUrl.trim();
    let wechatId = '';
    if (sourceUrl) {
      const m = sourceUrl.match(WECHAT_URL_RE);
      if (!m) throw new Error(`公众号链接格式不正确：${sourceUrl}`);
      wechatId = m[1];
      sourceUrl = `https://mp.weixin.qq.com/s/${wechatId}`;
    }
    const topic = opts.topic || 'maker';
    if (!TOPICS.some((t) => t.id === topic)) {
      throw new Error(`无效的 topic：${topic}`);
    }
    const type = opts.type || 'project';
    if (!TYPES.some((t) => t.id === type)) {
      throw new Error(`无效的 type：${type}`);
    }
    const tags = opts.tags
      ? opts.tags.split(/[,，、]+/).map((s) => s.trim()).filter(Boolean)
      : [];
    const coverIndex = opts.noCover || localImages.length === 0
      ? -1
      : Math.min(Math.max(0, opts.coverIndex), localImages.length - 1);

    meta = {
      title,
      slug,
      sourceUrl,
      wechatId,
      topic,
      type,
      tags,
      excerpt: opts.excerpt.trim(),
      coverIndex,
    };
  }

  const publicBaseUrl = `/images/writing/articles/${meta.slug}`;
  const targetImageDir = path.join(writingImageRoot, meta.slug);
  const targetMdPath = path.join(writingContentDir, `${meta.slug}.md`);

  if (opts.dryRun) {
    logInfo('--- DRY RUN 预览 ---');
    logInfo(JSON.stringify({ ...meta, publishedAt, localImages: localImages.map((i) => i.absPath), targetMdPath, targetImageDir }, null, 2));
    return { ...meta, updated: false, dryRun: true };
  }

  if (opts.interactive) {
    notify('正在处理文章与图片', `《${meta.title}》正在转换图片并校验构建...`, 'Pop');
  }

  // 1. 转换并复制本地图片
  const imageMap = convertAndCopyImages(localImages, targetImageDir, publicBaseUrl);

  // 2. 重写正文图片路径并写入 src/content/writing/<slug>.md
  const finalBody = rewriteImagePaths(strippedBody, sourceDir, imageMap).trimEnd() + '\n';
  fs.mkdirSync(writingContentDir, { recursive: true });
  fs.writeFileSync(targetMdPath, finalBody, 'utf8');
  logInfo(`已写入正文：${targetMdPath}（图片 ${imageMap.size} 张）`);

  // 3. 更新 src/data/writing.json
  const entryId = meta.wechatId || meta.slug;
  const existingIdx = existingEntries.findIndex(
    (item) => item.localSlug === meta.slug || item.id === entryId,
  );
  const maxOrder = existingEntries.reduce(
    (max, item) => Math.max(max, Number(item.editorialOrder) || 0),
    0,
  );

  let cover;
  if (meta.coverIndex >= 0 && localImages[meta.coverIndex]) {
    const mappedCover = imageMap.get(localImages[meta.coverIndex].absPath);
    if (mappedCover) {
      cover = {
        src: mappedCover.publicPath,
        alt: mappedCover.alt || meta.title,
      };
    }
  }

  const nextEntry = {
    id: entryId,
    title: meta.title,
    source: 'wechat',
    topic: meta.topic,
    type: meta.type,
    tags: meta.tags,
    publishedAt,
    dateStatus: 'verified',
    editorialOrder: existingIdx >= 0 ? existingEntries[existingIdx].editorialOrder : maxOrder + 1,
    ...(existingIdx >= 0 && existingEntries[existingIdx].featured !== undefined
      ? { featured: existingEntries[existingIdx].featured }
      : {}),
    ...(meta.excerpt ? { excerpt: meta.excerpt } : {}),
    ...(cover ? { cover } : {}),
    localSlug: meta.slug,
    ...(meta.sourceUrl ? { sourceUrl: meta.sourceUrl } : {}),
  };

  const isUpdate = existingIdx >= 0;
  if (isUpdate) {
    existingEntries[existingIdx] = nextEntry;
  } else {
    existingEntries.unshift(nextEntry);
  }
  fs.writeFileSync(writingJsonPath, `${JSON.stringify(existingEntries, null, 2)}\n`, 'utf8');
  logInfo(`已${isUpdate ? '更新' : '新增'}索引：${writingJsonPath} (id=${entryId}, 站内首发=${!meta.sourceUrl})`);

  // 4. 运行 Astro 检查与构建
  if (!opts.noBuild) {
    runCommandInRepo('pnpm', ['check'], repoRoot);
    runCommandInRepo('pnpm', ['build'], repoRoot);
    logInfo('pnpm check 与 pnpm build 通过');
  }

  // 5. 自动 git add + commit + push（暂存本次文章及 writing.json 关联的未跟踪文章资源，避免索引断链）
  let pushed = false;
  if (!opts.noGit) {
    const pathsToStage = new Set([
      path.relative(repoRoot, targetMdPath),
      path.relative(repoRoot, writingJsonPath),
    ]);
    if (imageMap.size > 0 && fs.existsSync(targetImageDir)) {
      pathsToStage.add(path.relative(repoRoot, targetImageDir));
    }
    // 防断链保护：若 writing.json 中还包含其他未提交的 localSlug，一并补齐其正文与图片目录
    for (const item of existingEntries) {
      if (!item.localSlug) continue;
      const mdRel = path.join('src/content/writing', `${item.localSlug}.md`);
      const imgDirRel = path.join('public/images/writing/articles', item.localSlug);
      if (fs.existsSync(path.join(repoRoot, mdRel))) {
        const statusOut = execFileSync('git', ['status', '--porcelain', '--', mdRel], {
          cwd: repoRoot,
          encoding: 'utf8',
        }).trim();
        if (statusOut) {
          pathsToStage.add(mdRel);
          if (fs.existsSync(path.join(repoRoot, imgDirRel))) {
            pathsToStage.add(imgDirRel);
          }
        }
      }
    }
    runCommandInRepo('git', ['add', '--', ...pathsToStage], repoRoot);

    let hasStagedChanges = true;
    try {
      execFileSync('git', ['diff', '--cached', '--quiet'], { cwd: repoRoot });
      hasStagedChanges = false;
    } catch {
      hasStagedChanges = true;
    }

    if (hasStagedChanges) {
      const actionVerb = isUpdate ? '更新' : meta.sourceUrl ? '发布' : '首发';
      const commitMsg = `writing: ${actionVerb}《${meta.title}》`;
      runCommandInRepo('git', ['commit', '-m', commitMsg], repoRoot);
      pushWithGithubSsh443Fallback(repoRoot);
      pushed = true;
      logInfo(`已完成 git commit 并推送远端：${commitMsg}`);
    } else {
      logInfo('暂存区无变化，跳过 git commit 与 push');
    }
  }

  return { ...meta, isUpdate, pushed, imageCount: imageMap.size };
}

function main() {
  appendLog('=== publish-blog-article started ===');
  const opts = parseCliArgs(process.argv.slice(2));
  if (opts.files.length === 0) {
    const msg = '请提供一个或多个 Markdown 文件路径。';
    logError(msg);
    if (opts.interactive) showAlert('未选中文件', msg);
    process.exit(1);
  }

  const results = [];
  for (const file of opts.files) {
    try {
      const res = publishOneFile(file, opts);
      results.push(res);
      if (opts.interactive && !res.dryRun) {
        const badge = res.sourceUrl ? '公众号同步' : '站内首发';
        const statusText = res.pushed ? '已构建并推送到远端' : '已写入本地并完成校验';
        notify(
          `博客${badge}成功`,
          `《${res.title}》${statusText}（/writing/${res.slug}/，图片 ${res.imageCount} 张）`,
          'Glass',
        );
      }
    } catch (err) {
      if (err.code === 'USER_CANCELLED') {
        logInfo('用户取消操作');
        process.exit(0);
      }
      const stderr = err.stderr ? String(err.stderr).trim() : '';
      const detail = stderr ? `${err.message}\n${stderr}` : err.message;
      logError(`发布失败 (${file}): ${detail}`);
      if (opts.interactive) {
        notify('博客发布失败', `${path.basename(file)} 处理出错，详情见 ${LOG_FILE}`, 'Basso');
        showAlert('发布到个人博客失败', `${detail.slice(0, 600)}\n\n完整日志：${LOG_FILE}`);
      }
      process.exit(1);
    }
  }
}

main();
