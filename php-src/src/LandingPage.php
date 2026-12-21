<?php
declare(strict_types=1);

namespace PapiHost;

/**
 * Renders the public applh.com landing page and handles contact form submissions.
 * Lives outside public/ so public/index.php remains a minimal front controller.
 */
final class LandingPage
{
    public function render(): never
    {
        $seo = new SeoControl();
        $seoEnabled = $seo->isEnabled();
        $mailer = new ContactMailer();

        $method = strtoupper((string) ($_SERVER['REQUEST_METHOD'] ?? 'GET'));
        $acceptHeader = (string) ($_SERVER['HTTP_ACCEPT'] ?? '');
        $contentTypeHeader = (string) ($_SERVER['CONTENT_TYPE'] ?? '');
        $expectsJson = str_contains($acceptHeader, 'application/json') || str_contains($contentTypeHeader, 'application/json');

        $formResult = null;
        $formValues = [
            'name' => '',
            'email' => '',
            'organization' => '',
            'topic' => 'studio',
            'message' => '',
        ];

        if ($method === 'POST') {
            $rawPayload = [];
            if (str_contains($contentTypeHeader, 'application/json')) {
                $decoded = json_decode((string) file_get_contents('php://input'), true);
                if (is_array($decoded)) {
                    $rawPayload = $decoded;
                }
            } else {
                $rawPayload = $_POST;
            }

            $formValues = [
                'name' => trim((string) ($rawPayload['name'] ?? '')),
                'email' => trim((string) ($rawPayload['email'] ?? '')),
                'organization' => trim((string) ($rawPayload['organization'] ?? '')),
                'topic' => trim((string) ($rawPayload['topic'] ?? 'studio')),
                'message' => trim((string) ($rawPayload['message'] ?? '')),
            ];

            $formResult = $mailer->handleSubmission($rawPayload, true);

            if ($expectsJson) {
                header('Content-Type: application/json; charset=utf-8');
                header('X-Content-Type-Options: nosniff');
                header('Cache-Control: no-store, max-age=0');
                http_response_code($formResult['status']);
                echo json_encode($formResult, JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE);
                exit;
            }

            if ($formResult['ok']) {
                $formValues = [
                    'name' => '',
                    'email' => '',
                    'organization' => '',
                    'topic' => 'studio',
                    'message' => '',
                ];
            }
        }

        $csrfToken = $mailer->createCsrfToken();

        header('Content-Type: text/html; charset=utf-8');
        header('X-Content-Type-Options: nosniff');
        header('X-Frame-Options: SAMEORIGIN');
        header('Referrer-Policy: strict-origin-when-cross-origin');
        $seo->applyHttpHeaders();

        $h = static fn(string $value): string => htmlspecialchars($value, ENT_QUOTES | ENT_SUBSTITUTE, 'UTF-8');

        $canonicalUrl = 'https://applh.com/';
        $pageTitle = 'applh.com — AI Startup Studio & Applied AI Ventures';
        $pageDescription = 'applh.com is an independent AI startup studio building applied AI products and hands-on learning ecosystems, including fraise.ai.studio and formations.ai.studio.';

        $jsonLd = json_encode([
            '@context' => 'https://schema.org',
            '@graph' => [
                [
                    '@type' => 'Organization',
                    '@id' => 'https://applh.com/#organization',
                    'name' => 'applh.com',
                    'alternateName' => 'applh AI Startup Studio',
                    'url' => 'https://applh.com/',
                    'description' => $pageDescription,
                    'subOrganization' => [
                        [
                            '@type' => 'Organization',
                            'name' => 'fraise.ai.studio',
                            'url' => 'https://fraise.ai.studio/',
                            'description' => 'Applied AI product lab designing fast, focused generative software products for everyday creative and operational workflows.',
                        ],
                        [
                            '@type' => 'Organization',
                            'name' => 'formations.ai.studio',
                            'url' => 'https://formations.ai.studio/',
                            'description' => 'Hands-on AI training, workshops, and technical curricula helping teams and builders ship production AI systems.',
                        ],
                    ],
                ],
                [
                    '@type' => 'WebSite',
                    '@id' => 'https://applh.com/#website',
                    'url' => 'https://applh.com/',
                    'name' => 'applh.com — AI Startup Studio',
                    'publisher' => ['@id' => 'https://applh.com/#organization'],
                    'inLanguage' => 'en',
                ],
                [
                    '@type' => 'ContactPage',
                    '@id' => 'https://applh.com/#contact',
                    'url' => 'https://applh.com/#contact',
                    'name' => 'Contact applh.com AI Startup Studio',
                    'isPartOf' => ['@id' => 'https://applh.com/#website'],
                    'about' => ['@id' => 'https://applh.com/#organization'],
                ],
            ],
        ], JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE | JSON_PRETTY_PRINT);
        ?>
<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title><?php echo $h($pageTitle); ?></title>
  <meta name="description" content="<?php echo $h($pageDescription); ?>" />
  <meta name="robots" content="<?php echo $h($seo->robotsMetaContent()); ?>" />
  <meta name="theme-color" content="#0f172a" />
  <?php if ($seoEnabled): ?>
  <link rel="canonical" href="<?php echo $h($canonicalUrl); ?>" />
  <?php endif; ?>

  <meta property="og:type" content="website" />
  <meta property="og:site_name" content="applh.com" />
  <meta property="og:url" content="<?php echo $h($canonicalUrl); ?>" />
  <meta property="og:title" content="<?php echo $h($pageTitle); ?>" />
  <meta property="og:description" content="<?php echo $h($pageDescription); ?>" />
  <meta property="og:locale" content="en_US" />

  <meta name="twitter:card" content="summary_large_image" />
  <meta name="twitter:title" content="<?php echo $h($pageTitle); ?>" />
  <meta name="twitter:description" content="<?php echo $h($pageDescription); ?>" />

  <?php if ($seoEnabled): ?>
  <script type="application/ld+json"><?php echo $jsonLd ?: '{}'; ?></script>
  <?php endif; ?>

  <style>
    :root {
      --bg: #f8fafc;
      --surface: #ffffff;
      --surface-subtle: #f1f5f9;
      --ink: #0f172a;
      --ink-secondary: #475569;
      --ink-muted: #64748b;
      --border: #e2e8f0;
      --accent: #1d4ed8;
      --accent-hover: #1e40af;
      --danger: #b91c1c;
      --danger-bg: #fef2f2;
      --danger-border: #fecaca;
      --success: #15803d;
      --success-bg: #f0fdf4;
      --success-border: #bbf7d0;
      --radius-md: 10px;
      --radius-lg: 14px;
      --font-display: "Plus Jakarta Sans", -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      --font-sans: "Public Sans", -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      --font-mono: "JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, monospace;
    }

    *, *::before, *::after { box-sizing: border-box; }
    html { scroll-behavior: smooth; }
    @media (prefers-reduced-motion: reduce) {
      html { scroll-behavior: auto; }
      *, *::before, *::after { transition-duration: 0.01ms !important; animation-duration: 0.01ms !important; }
    }

    body {
      margin: 0;
      font-family: var(--font-sans);
      font-size: 16px;
      line-height: 1.6;
      color: var(--ink);
      background: var(--bg);
      -webkit-font-smoothing: antialiased;
    }

    .skip-link {
      position: absolute;
      left: -9999px;
      top: 12px;
      background: var(--ink);
      color: #ffffff;
      padding: 10px 16px;
      border-radius: 8px;
      font-size: 14px;
      font-weight: 600;
      text-decoration: none;
      z-index: 100;
    }
    .skip-link:focus { left: 16px; }

    .container {
      width: 100%;
      max-width: 1152px;
      margin: 0 auto;
      padding: 0 24px;
    }

    /* 3-Zone Top Bar */
    .topbar {
      position: sticky;
      top: 0;
      z-index: 30;
      background: rgba(255, 255, 255, 0.94);
      backdrop-filter: blur(8px);
      border-bottom: 1px solid var(--border);
    }
    .topbar-inner {
      height: 64px;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 32px;
    }
    .brand {
      font-family: var(--font-display);
      font-size: 18px;
      font-weight: 700;
      letter-spacing: -0.02em;
      color: var(--ink);
      text-decoration: none;
      white-space: nowrap;
      flex-shrink: 0;
    }
    .nav {
      display: flex;
      align-items: center;
      gap: 28px;
    }
    .nav a {
      font-size: 14px;
      font-weight: 500;
      color: var(--ink-secondary);
      text-decoration: none;
      white-space: nowrap;
      transition: color 150ms ease;
    }
    .nav a:hover, .nav a:focus-visible {
      color: var(--ink);
      text-decoration: underline;
      text-underline-offset: 5px;
    }
    .btn {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 8px;
      min-height: 44px;
      padding: 10px 20px;
      border-radius: 8px;
      font-family: var(--font-sans);
      font-size: 14px;
      font-weight: 600;
      text-decoration: none;
      border: 1px solid transparent;
      cursor: pointer;
      white-space: nowrap;
      flex-shrink: 0;
      transition: background-color 150ms ease, color 150ms ease, border-color 150ms ease;
    }
    .btn-primary {
      background: var(--accent);
      color: #ffffff;
    }
    .btn-primary:hover { background: var(--accent-hover); }
    .btn-primary:disabled { opacity: 0.65; cursor: not-allowed; }
    .btn-secondary {
      background: var(--surface);
      color: var(--ink);
      border-color: var(--border);
    }
    .btn-secondary:hover { background: var(--surface-subtle); }
    .topbar-cta {
      min-height: 40px;
      padding: 8px 16px;
      font-size: 13px;
    }

    a:focus-visible, button:focus-visible, input:focus-visible, select:focus-visible, textarea:focus-visible {
      outline: 2px solid var(--accent);
      outline-offset: 2px;
    }

    section { padding: 72px 0; }
    .section-divider { border-top: 1px solid var(--border); }

    .kicker {
      font-size: 13px;
      font-weight: 600;
      color: var(--accent);
      margin: 0 0 12px 0;
    }
    h1, h2, h3 {
      font-family: var(--font-display);
      letter-spacing: -0.025em;
      color: var(--ink);
      margin: 0;
    }
    h1 {
      font-size: clamp(2.25rem, 4vw, 3.5rem);
      line-height: 1.08;
      font-weight: 700;
      text-wrap: balance;
      max-width: 18ch;
    }
    h2 {
      font-size: clamp(1.625rem, 2.5vw, 2.25rem);
      line-height: 1.18;
      font-weight: 700;
      text-wrap: balance;
    }
    h3 {
      font-size: 20px;
      line-height: 1.3;
      font-weight: 600;
    }
    .lead {
      font-size: 17px;
      color: var(--ink-secondary);
      max-width: 60ch;
      margin: 20px 0 0 0;
    }
    .mono { font-family: var(--font-mono); }

    /* Hero */
    .hero-grid {
      display: grid;
      grid-template-columns: 1.2fr 1fr;
      gap: 48px;
      align-items: stretch;
    }
    .hero-actions {
      margin-top: 28px;
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 16px;
    }
    .hero-panel {
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: var(--radius-lg);
      padding: 32px;
      display: flex;
      flex-direction: column;
      justify-content: space-between;
      gap: 24px;
    }
    .studio-facts {
      margin-top: 48px;
      padding-top: 28px;
      border-top: 1px solid var(--border);
      display: grid;
      grid-template-columns: repeat(3, 1fr);
      gap: 24px;
    }
    .fact-label {
      font-size: 12px;
      color: var(--ink-muted);
      margin-bottom: 4px;
    }
    .fact-value {
      font-size: 14px;
      font-weight: 600;
      color: var(--ink);
    }

    /* Ecosystem Showcases */
    .ecosystem-grid {
      margin-top: 40px;
      display: grid;
      grid-template-columns: repeat(2, 1fr);
      gap: 28px;
    }
    .venture-card {
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: var(--radius-lg);
      padding: 32px;
      display: flex;
      flex-direction: column;
      justify-content: space-between;
      gap: 24px;
    }
    .meta-line {
      font-size: 13px;
      color: var(--ink-muted);
      margin: 0 0 10px 0;
    }
    .venture-domain {
      font-family: var(--font-mono);
      font-size: 14px;
      font-weight: 600;
      color: var(--accent);
      margin: 6px 0 14px 0;
    }
    .venture-list {
      margin: 16px 0 0 0;
      padding: 0;
      list-style: none;
      border-top: 1px solid var(--border);
    }
    .venture-list li {
      padding: 10px 0;
      border-bottom: 1px solid var(--border);
      font-size: 14px;
      color: var(--ink-secondary);
    }
    .venture-link {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      font-size: 14px;
      font-weight: 600;
      color: var(--accent);
      text-decoration: none;
    }
    .venture-link:hover { text-decoration: underline; text-underline-offset: 4px; }

    /* Approach */
    .approach-list {
      margin-top: 36px;
      border-top: 1px solid var(--border);
    }
    .approach-row {
      display: grid;
      grid-template-columns: 280px 1fr;
      gap: 32px;
      padding: 28px 0;
      border-bottom: 1px solid var(--border);
    }
    .approach-row p {
      margin: 0;
      color: var(--ink-secondary);
      max-width: 62ch;
    }

    /* Contact */
    .contact-grid {
      display: grid;
      grid-template-columns: 5fr 7fr;
      gap: 48px;
      align-items: start;
    }
    .contact-card {
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: var(--radius-lg);
      padding: 32px;
    }
    .form-grid {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 18px;
    }
    .field { display: flex; flex-direction: column; gap: 6px; margin-bottom: 18px; }
    .form-grid .field { margin-bottom: 0; }
    label { font-size: 13px; font-weight: 600; color: var(--ink); }
    input[type="text"], input[type="email"], select, textarea {
      width: 100%;
      font-family: var(--font-sans);
      font-size: 15px;
      color: var(--ink);
      background: var(--surface);
      border: 1px solid #cbd5e1;
      border-radius: 8px;
      padding: 11px 14px;
    }
    textarea { min-height: 132px; resize: vertical; }
    .hp-field {
      position: absolute;
      left: -9999px;
      width: 1px;
      height: 1px;
      overflow: hidden;
    }
    .field-error { font-size: 13px; color: var(--danger); margin: 0; }
    .alert {
      padding: 14px 16px;
      border-radius: 8px;
      font-size: 14px;
      margin-bottom: 20px;
      border: 1px solid transparent;
    }
    .alert-success {
      background: var(--success-bg);
      border-color: var(--success-border);
      color: var(--success);
    }
    .alert-error {
      background: var(--danger-bg);
      border-color: var(--danger-border);
      color: var(--danger);
    }

    /* Footer */
    footer {
      border-top: 1px solid var(--border);
      background: var(--surface);
      padding: 40px 0;
      font-size: 14px;
      color: var(--ink-muted);
    }
    .footer-inner {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 20px;
    }
    .footer-links {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 20px;
    }
    .footer-links a {
      color: var(--ink-secondary);
      text-decoration: none;
    }
    .footer-links a:hover { color: var(--ink); text-decoration: underline; }

    @media (max-width: 900px) {
      .nav { display: none; }
      .hero-grid, .ecosystem-grid, .contact-grid, .approach-row { grid-template-columns: 1fr; }
      .studio-facts { grid-template-columns: 1fr; }
      .form-grid { grid-template-columns: 1fr; }
      section { padding: 48px 0; }
      .contact-card, .venture-card, .hero-panel { padding: 24px; }
    }
  </style>
</head>
<body>
  <a class="skip-link" href="#main-content">Skip to main content</a>

  <header class="topbar">
    <div class="container topbar-inner">
      <a class="brand" href="#top" aria-label="applh.com home">applh.com</a>
      <nav class="nav" aria-label="Primary navigation">
        <a href="#studio">Studio</a>
        <a href="#ecosystem">Ecosystem</a>
        <a href="#approach">Approach</a>
        <a href="#contact">Contact</a>
      </nav>
      <a class="btn btn-primary topbar-cta" href="#contact">Start a Conversation</a>
    </div>
  </header>

  <main id="main-content">
    <section id="studio" aria-labelledby="hero-heading">
      <div class="container">
        <div class="hero-grid">
          <div>
            <p class="kicker">AI Startup Studio · applh.com</p>
            <h1 id="hero-heading">Building focused AI products and applied learning ecosystems.</h1>
            <p class="lead">
              <strong>applh.com</strong> is an independent AI startup studio turning applied artificial intelligence research into fast, reliable web products and practical training programs for builders and teams.
            </p>
            <div class="hero-actions">
              <a class="btn btn-primary" href="#contact">Start a Conversation</a>
              <a class="btn btn-secondary" href="#ecosystem">Explore Ecosystem</a>
            </div>
          </div>

          <aside class="hero-panel" aria-label="Studio architecture summary">
            <div>
              <p class="meta-line">Published Domain · Independent Venture Studio</p>
              <h2 style="font-size: 22px;">Two connected pillars, one engineering core.</h2>
              <p style="margin: 12px 0 0 0; font-size: 15px; color: var(--ink-secondary);">
                Every venture built under <span class="mono">applh.com</span> shares lightweight web standards, reproducible AI workflows, and real-world operator feedback loops.
              </p>
            </div>
            <div>
              <div style="padding: 12px 0; border-top: 1px solid var(--border); display: flex; justify-content: space-between; gap: 12px; font-size: 14px;">
                <span style="color: var(--ink-muted);">Applied AI Products</span>
                <a class="mono venture-link" href="https://fraise.ai.studio" target="_blank" rel="noopener noreferrer">fraise.ai.studio &rarr;</a>
              </div>
              <div style="padding: 12px 0; border-top: 1px solid var(--border); border-bottom: 1px solid var(--border); display: flex; justify-content: space-between; gap: 12px; font-size: 14px;">
                <span style="color: var(--ink-muted);">AI Training &amp; Curricula</span>
                <a class="mono venture-link" href="https://formations.ai.studio" target="_blank" rel="noopener noreferrer">formations.ai.studio &rarr;</a>
              </div>
            </div>
          </aside>
        </div>

        <div class="studio-facts">
          <div>
            <div class="fact-label">Published Domain</div>
            <div class="fact-value mono">https://applh.com</div>
          </div>
          <div>
            <div class="fact-label">Ecosystem Ventures</div>
            <div class="fact-value">fraise.ai.studio &middot; formations.ai.studio</div>
          </div>
          <div>
            <div class="fact-label">Studio Contact</div>
            <div class="fact-value">
              <a class="venture-link" href="#contact">Use Contact Form &rarr;</a>
            </div>
          </div>
        </div>
      </div>
    </section>

    <section id="ecosystem" class="section-divider" aria-labelledby="ecosystem-heading">
      <div class="container">
        <p class="kicker">Studio Ecosystem</p>
        <h2 id="ecosystem-heading">Active ventures built and operated by applh.com</h2>
        <p class="lead">
          Each platform addresses a distinct layer of the AI adoption curve—from dedicated software products to structured team enablement.
        </p>

        <div class="ecosystem-grid">
          <article class="venture-card" aria-labelledby="venture-fraise">
            <div>
              <p class="meta-line">Venture 01 &middot; Applied AI Product Lab</p>
              <h3 id="venture-fraise">fraise.ai.studio</h3>
              <p class="venture-domain">https://fraise.ai.studio</p>
              <p style="margin: 0; color: var(--ink-secondary); font-size: 15px;">
                A dedicated product studio crafting focused generative AI tools and lightweight web applications designed for immediate day-to-day utility.
              </p>
              <ul class="venture-list">
                <li>Rapid prototyping from model capability to shippable web interface</li>
                <li>Human-in-the-loop creative and operational AI workflows</li>
                <li>Clean, standards-compliant web architecture built for speed</li>
              </ul>
            </div>
            <div>
              <a class="venture-link" href="https://fraise.ai.studio" target="_blank" rel="noopener noreferrer">
                Visit fraise.ai.studio <span aria-hidden="true">&nearr;</span>
              </a>
            </div>
          </article>

          <article class="venture-card" aria-labelledby="venture-formations">
            <div>
              <p class="meta-line">Venture 02 &middot; AI Training &amp; Applied Learning</p>
              <h3 id="venture-formations">formations.ai.studio</h3>
              <p class="venture-domain">https://formations.ai.studio</p>
              <p style="margin: 0; color: var(--ink-secondary); font-size: 15px;">
                Structured AI training programs, technical workshops, and practical curricula helping engineering teams, founders, and operators build with modern AI responsibly.
              </p>
              <ul class="venture-list">
                <li>Hands-on engineering workshops grounded in production use cases</li>
                <li>Applied agentic workflows, evaluation methods, and deployment patterns</li>
                <li>Tailored upskilling tracks for organizations and independent builders</li>
              </ul>
            </div>
            <div>
              <a class="venture-link" href="https://formations.ai.studio" target="_blank" rel="noopener noreferrer">
                Visit formations.ai.studio <span aria-hidden="true">&nearr;</span>
              </a>
            </div>
          </article>
        </div>
      </div>
    </section>

    <section id="approach" class="section-divider" aria-labelledby="approach-heading">
      <div class="container">
        <p class="kicker">How We Build</p>
        <h2 id="approach-heading">Engineering discipline over hype</h2>
        <div class="approach-list">
          <div class="approach-row">
            <h3>01. Problem-First Prototyping</h3>
            <p>
              We start from concrete workflow bottlenecks and validate with working software early, ensuring every AI feature earns its place through measurable clarity and reliability.
            </p>
          </div>
          <div class="approach-row">
            <h3>02. Web Standards &amp; Longevity</h3>
            <p>
              Our ventures prioritize semantic HTML, accessible interfaces, fast initial loads, and portable infrastructure that runs cleanly across modern cloud and standard hosting stacks.
            </p>
          </div>
          <div class="approach-row">
            <h3>03. Shared Studio Ecosystem</h3>
            <p>
              Insights from product engineering at <span class="mono">fraise.ai.studio</span> feed directly into training curricula at <span class="mono">formations.ai.studio</span>, creating a compounding loop across <span class="mono">applh.com</span>.
            </p>
          </div>
        </div>
      </div>
    </section>

    <section id="contact" class="section-divider" aria-labelledby="contact-heading">
      <div class="container">
        <div class="contact-grid">
          <div>
            <p class="kicker">Contact applh.com</p>
            <h2 id="contact-heading">Discuss a venture, product, or training program.</h2>
            <p class="lead" style="font-size: 15px;">
              Reach our studio team directly regarding venture partnerships, <span class="mono">fraise.ai.studio</span> product collaborations, or custom workshops through <span class="mono">formations.ai.studio</span>.
            </p>
            <div style="margin-top: 28px; padding-top: 20px; border-top: 1px solid var(--border); font-size: 14px;">
              <div class="fact-label">Inquiry Routing</div>
              <p style="margin: 6px 0 0 0; color: var(--ink-secondary); font-size: 13px;">
                Use the contact form to reach the <span class="mono">applh.com</span> studio team securely.
              </p>
            </div>
          </div>

          <div class="contact-card">
            <?php if (is_array($formResult)): ?>
              <div
                id="contact-status"
                role="<?php echo $formResult['ok'] ? 'status' : 'alert'; ?>"
                class="alert <?php echo $formResult['ok'] ? 'alert-success' : 'alert-error'; ?>"
              >
                <strong><?php echo $formResult['ok'] ? 'Message sent.' : 'Unable to send message.'; ?></strong>
                <?php echo ' ' . $h((string) $formResult['message']); ?>
                <?php if (!empty($formResult['referenceId'])): ?>
                  <div class="mono" style="margin-top: 6px; font-size: 12px;">Reference: <?php echo $h((string) $formResult['referenceId']); ?></div>
                <?php endif; ?>
              </div>
            <?php else: ?>
              <div id="contact-status" role="status" aria-live="polite" hidden></div>
            <?php endif; ?>

            <form id="applh-contact-form" method="post" action="#contact" novalidate>
              <input type="hidden" name="csrf_token" value="<?php echo $h($csrfToken); ?>" />

              <div class="hp-field" aria-hidden="true">
                <label for="contact-website">Leave this field blank</label>
                <input id="contact-website" name="website" type="text" tabindex="-1" autocomplete="off" value="" />
              </div>

              <div class="form-grid" style="margin-bottom: 18px;">
                <div class="field">
                  <label for="contact-name">Full Name</label>
                  <input
                    id="contact-name"
                    name="name"
                    type="text"
                    required
                    autocomplete="name"
                    maxlength="120"
                    placeholder="Alex Martin"
                    value="<?php echo $h($formValues['name']); ?>"
                  />
                  <?php if (!empty($formResult['fieldErrors']['name'])): ?>
                    <p class="field-error"><?php echo $h((string) $formResult['fieldErrors']['name']); ?></p>
                  <?php endif; ?>
                </div>

                <div class="field">
                  <label for="contact-email">Email Address</label>
                  <input
                    id="contact-email"
                    name="email"
                    type="email"
                    required
                    autocomplete="email"
                    maxlength="254"
                    placeholder="alex@company.com"
                    value="<?php echo $h($formValues['email']); ?>"
                  />
                  <?php if (!empty($formResult['fieldErrors']['email'])): ?>
                    <p class="field-error"><?php echo $h((string) $formResult['fieldErrors']['email']); ?></p>
                  <?php endif; ?>
                </div>
              </div>

              <div class="form-grid" style="margin-bottom: 18px;">
                <div class="field">
                  <label for="contact-organization">Organization (Optional)</label>
                  <input
                    id="contact-organization"
                    name="organization"
                    type="text"
                    autocomplete="organization"
                    maxlength="120"
                    placeholder="Company or studio"
                    value="<?php echo $h($formValues['organization']); ?>"
                  />
                </div>

                <div class="field">
                  <label for="contact-topic">Ecosystem Focus</label>
                  <select id="contact-topic" name="topic">
                    <?php foreach (ContactMailer::TOPICS as $topicKey => $topicLabel): ?>
                      <option value="<?php echo $h($topicKey); ?>"<?php echo $formValues['topic'] === $topicKey ? ' selected' : ''; ?>>
                        <?php echo $h($topicLabel); ?>
                      </option>
                    <?php endforeach; ?>
                  </select>
                </div>
              </div>

              <div class="field">
                <label for="contact-message">Message</label>
                <textarea
                  id="contact-message"
                  name="message"
                  required
                  maxlength="3000"
                  placeholder="Tell us about your project, partnership idea, or training goals..."
                ><?php echo $h($formValues['message']); ?></textarea>
                <?php if (!empty($formResult['fieldErrors']['message'])): ?>
                  <p class="field-error"><?php echo $h((string) $formResult['fieldErrors']['message']); ?></p>
                <?php endif; ?>
              </div>

              <button id="contact-submit" type="submit" class="btn btn-primary" style="width: 100%;">
                Send Message
              </button>
            </form>
          </div>
        </div>
      </div>
    </section>
  </main>

  <footer>
    <div class="container footer-inner">
      <div>
        <strong style="color: var(--ink); font-family: var(--font-display);">applh.com</strong>
        <span> &middot; AI Startup Studio &middot; &copy; <?php echo gmdate('Y'); ?></span>
      </div>
      <nav class="footer-links" aria-label="Footer links">
        <a href="https://fraise.ai.studio" target="_blank" rel="noopener noreferrer">fraise.ai.studio</a>
        <a href="https://formations.ai.studio" target="_blank" rel="noopener noreferrer">formations.ai.studio</a>
        <a href="#contact">Contact</a>
      </nav>
    </div>
  </footer>

  <script>
    (function () {
      var form = document.getElementById('applh-contact-form');
      var statusBox = document.getElementById('contact-status');
      var submitBtn = document.getElementById('contact-submit');
      if (!form || !statusBox || !submitBtn || typeof window.fetch !== 'function') return;

      form.addEventListener('submit', function (event) {
        event.preventDefault();
        var formData = new FormData(form);
        var payload = {};
        formData.forEach(function (val, key) { payload[key] = String(val); });

        submitBtn.disabled = true;
        submitBtn.textContent = 'Sending...';
        statusBox.hidden = true;

        fetch(window.location.pathname || '/', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Accept': 'application/json'
          },
          body: JSON.stringify(payload)
        })
          .then(function (res) { return res.json().then(function (data) { return { ok: res.ok && data.ok, data: data }; }); })
          .then(function (result) {
            statusBox.hidden = false;
            statusBox.className = 'alert ' + (result.ok ? 'alert-success' : 'alert-error');
            statusBox.setAttribute('role', result.ok ? 'status' : 'alert');
            statusBox.textContent = result.data.message || (result.ok ? 'Message sent.' : 'Unable to send message.');
            if (result.ok && result.data.referenceId) {
              statusBox.textContent += ' Reference: ' + result.data.referenceId;
              form.reset();
            }
          })
          .catch(function () {
            statusBox.hidden = false;
            statusBox.className = 'alert alert-error';
            statusBox.setAttribute('role', 'alert');
            statusBox.textContent = 'Network error while sending message. Please try again.';
          })
          .finally(function () {
            submitBtn.disabled = false;
            submitBtn.textContent = 'Send Message';
          });
      });
    })();
  </script>
</body>
</html>
        <?php
        exit;
    }
}
