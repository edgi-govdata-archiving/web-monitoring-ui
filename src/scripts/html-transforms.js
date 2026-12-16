import { versionUrl } from './tools.js';

/**
 * HtmlTransforms are functions that take an HTML Document and modify it in
 * some useful way, such as removing scripts.
 * @typedef {(document: HTMLDocument) => HTMLDocument} HtmlTransform
 */

/**
 * Takes several transforms and returns a new function that takes an html document,
 * runs the transform functions on it, and returns the resulting document.
 * @param {...HtmlTransform} The transforms to combine.
 * @returns {HtmlTransform}
 */
export function compose (...transforms) {
  transforms = transforms.filter(transform => !!transform);
  if (transforms.length === 0) {
    return x => x;
  }

  return (input) => {
    return transforms.reduce((output, transform) => {
      return transform(output);
    }, input);
  };
}

/**
 * Takes an html document, removes all the stylesheets and scripts from
 * the document. If any of them have a class or id that starts with 'wm-',
 * it keeps them as an exception.
 * Returns the resulting document.
 * @param {HTMLDocument} document The html document to change.
 * @returns {HTMLDocument}
 */
export function removeStyleAndScript (document) {
  // Stylesheets and scripts
  document.querySelectorAll('link[rel*="stylesheet"], style, script').forEach(node => {
    const isDiffNode = node.id.startsWith('wm-') ||
      Array.from(node.classList).some(name => name.startsWith('wm-'));

    if (!isDiffNode) {
      node.remove();
    }
  });

  // Inline style attributes
  document.querySelectorAll('[style]').forEach(node => node.removeAttribute('style'));

  return document;
}

/**
 * Removes any client-side redirects we can find and places a notice on the
 * page about the redirect.
 * @param {HTMLDocument} document The HTML document to change.
 * @returns {HTMLDocument}
 */
export function removeClientRedirect (document) {
  const metaRefresh = document.querySelector('meta[http-equiv="refresh"]');
  if (metaRefresh) {
    const targetMatch = (metaRefresh.content || '').match(/^\s*\d+;\s*url=(.*)$/);
    if (targetMatch) {
      metaRefresh.remove();
      const target = targetMatch[1];

      const banner = document.createElement('div');
      banner.className = 'wm-redirect-banner';
      Object.assign(banner.style, {
        background: '#fcf8e3',
        border: '1px solid #ddd',
        borderRadius: '5px',
        margin: '1.5em 1em',
        padding: '1em'
      });
      banner.innerHTML = `
        <h1>Client-Side Redirect</h1>
        <p>
          This page contains an automatic redirect that runs
          <em style="font-style: italic !important;">after</em> the page loads.
          Because the redirect happens after the page loads instead of before,
          we can’t show a highlighted comparison of the redirect destination.
        </p>
        <p>
          This page redirects to:
          <a href="${target}" target="_blank" rel="noopener noreferrer">
            <code style="font-family: monospace !important">
              ${escapeHtml(target)}
            </code>
          </a>
        </p>
      `;

      document.body.prepend(banner);
    }

  }

  return document;
}

/**
 * Prevents navigation from within a diff by forcing links to open in a new
 * tab when clicked. This helps ensure we don’t get in a state where one side
 * of a side-by-side diff has been navigated and viewer does not realize they
 * are no longer actually looking at a *diff*.
 *
 * NOTE: This requires the iframe displaying the diff to allow popups with the
 * `sandbox="allow-popups"` attribute.
 * @param {HTMLDocument} document The html document to transform.
 * @returns {HTMLDocument}
 */
export function addTargetBlank (document) {
  // Add target="_blank" to all <a> tags except intra-page and javascript: links
  document.querySelectorAll('a, map area').forEach(node => {
    const href = node.getAttribute('href') || '';
    if (href.startsWith('#')) {
      // For intra-page links, handle scrolling via JavaScript to avoid issues
      // with the <base> tag causing navigation to the original site URL.
      // Skip if onclick already exists (e.g., <a href="#" onclick="...">)
      if (!node.getAttribute('onclick')) {
        const targetId = href.slice(1);
        if (targetId) {
          // Anchors can target by id or name attribute
          // Escape backslashes first, then quotes for JS string context
          const escapedId = targetId.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
          // Use getElementsByName instead of querySelector to avoid CSS selector injection
          node.setAttribute(
            'onclick',
            `event.preventDefault();(document.getElementById('${escapedId}') || document.getElementsByName('${escapedId}')[0])?.scrollIntoView({ behavior: 'smooth' });`
          );
        }
        else {
          // href="#" should scroll to top
          node.setAttribute('onclick', 'event.preventDefault(); window.scrollTo({ top: 0, behavior: \'smooth\' });');
        }
      }
    }
    else if (!href.startsWith('javascript:')) {
      node.setAttribute('target', '_blank');
      node.setAttribute('rel', 'noreferrer');
    }
  });
  return document;
}

/**
 * Creates a transform that will rewrite subresource URLs to point to the
 * Wayback Machine. This is useful when we have snapshots of the page itself,
 * but not its subresources. It won't always work (Wayback won't always have
 * a snapshot of the subresource from a similar point in time), but it'll work
 * a lot better than just pointing to the original URL, which might be missing
 * or significantly altered by the time a diff is viewed.
 *
 * Note this *creates* the transform and is not the transform itself (because
 * the transform must be custom to a particular source URL and point in time).
 * @param {WebMonitoringDb.Page} page
 * @param {WebMonitoringDb.Version} version
 */
export function loadSubresourcesFromWayback (page, version) {
  return document => {
    // In some rare instances, there is old, messy version data from Versionista
    // that doesn't have a URL for the version, so fall back to page URL. :(
    const url = versionUrl(version) || page.url;
    const timestamp = createWaybackTimestamp(version.capture_time);
    document.querySelectorAll('link[rel="stylesheet"]').forEach(node => {
      for (const attribute of ['href', 'data-href']) {
        const value = node.getAttribute(attribute);
        if (value) {
          node.setAttribute(attribute, createWaybackUrl(value, timestamp, url));
        }
      }
    });
    document.querySelectorAll('script[src],img[src]').forEach(node => {
      node.src = createWaybackUrl(node.getAttribute('src'), timestamp, url);
    });
    // TODO: handle <picture> with all its subelements
    // TODO: SVG <use> directives
    // TODO: video/audio (similar structure to <picture>)

    return document;
  };
}

/**
 * Add support for synchronized scrolling, which keeps side-by-side views
 * scrolled to matching locations.
 *
 * This finds landmarks that should match across both views being compared and
 * injects scripts that broadcast a page's scroll position and that scroll the
 * page in response to messages about the other page being scrolled.
 *
 * @param {string} identifier Unique identifier for the page being modified.
 * @returns {Document}
 */
export function managedScrolling (identifier) {
  const origin = window.origin;
  return (document) => {
    markScrollLandmarks(document);
    injectScriptModule(document, inPageScrollModule, identifier, origin);
    return document;
  };
}

// ---------------------- Support Functions -----------------------------

/**
 * If a document is missing a `<head>` element, add one.
 * @param {Document} document
 */
function ensureDocumentHead (document) {
  if (!document.head) {
    const head = document.createElement('head');
    document.documentElement.insertAdjacentElement('afterbegin', head);
  }
}

function injectScriptModule (document, moduleFunction, ...args) {
  const injectedArgs = args.map(x => JSON.stringify(x)).join(',');

  const script = document.createElement('script');
  script.type = 'text/javascript';
  script.innerHTML = `(${moduleFunction})(${injectedArgs});`;

  ensureDocumentHead(document);
  const charsetDirective = document.head.querySelector('meta[charset]');
  if (charsetDirective) {
    charsetDirective.insertAdjacentElement('afterend', script);
  }
  else {
    document.head.insertAdjacentElement('afterbegin', script);
  }
}

/**
 * Find elements that are usable as scrolling landmarks and mark them in the
 * DOM as such. When syncing scrolling in side-by-side views, we use these
 * landmarks to denote the scroll postion (landmark X, offset to landmark X+1).
 * This lets synced scrolling keep related parts of the page side-by-side even
 * when big changes on one side have altered their locations.
 *
 * When the pages are live, `inPageScrollModule` (inserted into the pages
 * themselves) finds these landmarks and their positions on screen.
 *
 * TODO: Ideally we'd use the changes themselves as landmarks and not need this,
 * but the differ needs to be changed to output placeholders for the insertions
 * on the deletions side (and vice-versa), since a usable landmark has to be
 * present in both views we are syncing.
 *
 * @param {Document} document
 */
function markScrollLandmarks (document) {
  // This could probably use significant massaging over time for weird but
  // common patterns, like `.box`.
  const candidates = [...document.querySelectorAll(`
    h1, h2, h3, h4, h5, h6,
    .h1, .h2, .h3, .h4, .h5, .h6,
    header,footer,section,article,nav,
    .box
  `)];
  // Don't make a landmark if it doesn't have at least this  many characters.
  const minimumText = 8;
  let ids = new Map();
  for (const e of candidates) {
    if (e.matches(':is(.wm-diff *)')) continue;

    // Look through the first few characters of text in the candidate landmark
    // to see if it starts with a change. If so, don't use it.
    // It seems safe to have a change embedded later in the element; in that
    // case a matching element should still be present on both sides of the diff
    // and be usable as a landmark. This lets us use items with complex content
    // like header/footer or nested content like section as landmarks.
    let usable = true;
    let characters = '';
    const change = e.querySelector('.wm-diff');
    if (change) {
      const texts = document.createNodeIterator(e, NodeFilter.SHOW_TEXT);
      let textNode = null;
      while (characters.length < 30 && (textNode = texts.nextNode())) {
        if (textNode.parentElement.matches('.wm-diff,:is(.wm-diff *)')) {
          usable = false;
          break;
        }
        characters += textNode.nodeValue.trim().replace(/[\s\n:_-]/g, '');
      }
      usable = usable && characters.length > minimumText;
    }
    else {
      characters = e.textContent.trim().replace(/[\s\n:_-]/g, '');
      usable = usable && characters.length > minimumText;
    }

    if (usable) {
      // This element should be present in some form on both sides, and is
      // usable as a landmark.
      e.classList.add('wm-scroll-landmark');
      const idBase = characters.slice(0, 20).toLowerCase();
      const idIndex = (ids.get(idBase) || 0) + 1;
      ids.set(idBase, idIndex);
      e.setAttribute('wm-scroll-landmark', `${idBase}-${idIndex}`);
    }
  }

  // Special ARIA landmarks that should be unique on a page.
  [
    {
      id: '::banner::',
      selector: '[role="banner"], header:not(:is(aside, article, main, nav, section) header)',
    },
    {
      id: '::contentinfo::',
      selector: '[role="contentinfo"], footer:not(:is(aside, article, main, nav, section) footer)',
    },
    {
      id: '::main::',
      selector: '[role="main"], main',
    },
  ].forEach(({ id, selector }) => {
    const nodes = document.querySelectorAll(selector);
    if (nodes.length === 1) {
      nodes[0].classList.add('wm-scroll-landmark');
      nodes[0].setAttribute('wm-scroll-landmark', id);
    }
  });
}

function inPageScrollModule (identifier, appOrigin) {
  // Tracks whether we are currently setting the scroll position. If true, then
  // we can ignore scroll events.
  let __wm_autoScrolling = false;
  let __wm_scrollLandmarks = [];
  let __wm_scrollIds = new Map();

  window.addEventListener('scroll', (e) => {
    // console.log('SCROLL EVENT in frame ${identifier}, auto:', __wm_autoScrolling, e);
    if (__wm_autoScrolling) {
      __wm_autoScrolling = false;
      return;
    }

    const y = window.scrollY;
    let anchorMark = null;
    let nextMark = null;
    for (const mark of __wm_scrollLandmarks) {
      if (mark.usable) {
        if (mark.y > y) {
          nextMark = mark;
          break;
        }
        else {
          anchorMark = mark;
        }
      }
    }

    const maxY = getScrollMaxY();
    const anchorY = anchorMark?.y ?? 0;
    const nextY = nextMark?.y ?? maxY;

    // Need some better debug tooling.
    // eslint-disable-next-line no-constant-condition
    if (false) {
      console.log(`SCROLL CALC: anchorY=${anchorY}, y=${y}, nextY=${nextY} (anchor: "${anchorMark?.id || '<start>'}", next: "${nextMark?.id ?? '<end>'}")`, __wm_scrollLandmarks);
    }

    window.top.postMessage({
      from: identifier,
      type: '__wm_scroll',
      position: { x: window.scrollX, y },
      anchorMark: anchorMark?.id ?? '',
      nextMark: nextMark?.id ?? '',
      offset: (y - anchorY) / (nextY - anchorY),
      windowOffset: y / maxY,
    }, appOrigin);
  });

  window.addEventListener('message', (event) => {
    if (event.data.type === '__wm_scroll_to') {
      updateScrollLandmarks();
      let x = event.data.position.x;
      let y = event.data.position.y;

      let anchorMark = __wm_scrollIds.get(event.data.anchorMark);
      let nextMark = __wm_scrollIds.get(event.data.nextMark);
      let landmarkError = (event.data.anchorMark && !anchorMark?.usable)
        || (event.data.nextMark && !nextMark?.usable);

      if (landmarkError) {
        console.warn(`Could not find scroll landmark in ${identifier}, falling back to global offset`);
        y = event.data.windowOffset * getScrollMaxY();
      }
      else {
        let anchorY = anchorMark?.y ?? 0;
        let nextY = nextMark?.y ?? getScrollMaxY();
        y = anchorY + event.data.offset * (nextY - anchorY);
      }

      __wm_autoScrolling = true;
      window.scrollTo({ left: x, top: y, behavior: 'instant' });
    }
    else if (event.data.type === '__wm_scroll_landmarks_common') {
      for (const landmark of __wm_scrollLandmarks) {
        landmark.usable = event.data.landmarks.includes(landmark.id);
      }
    }
  });

  function getScrollMaxY () {
    const content = (document.scrollingElement || document.body).scrollHeight;
    return Math.max(0, content - document.documentElement.clientHeight);
  }

  function getScrollLandmarks () {
    // const rootBounds = document.documentElement.getBoundingClientRect();
    const baseX = window.scrollX;
    const baseY = window.scrollY;
    const maxY = getScrollMaxY();
    const minDistance = 16;
    let lastY = -Infinity;
    let lastIndex = -1;
    const result = Array.from(document.querySelectorAll('[wm-scroll-landmark]'))
      .map(node => {
        const id = node.getAttribute('wm-scroll-landmark')?.trim();
        if (!id) {
          console.error(`Scroll landmark in ${identifier} had invalid ID`);
          return null;
        }

        const index = ++lastIndex;
        const bounds = node.getBoundingClientRect();
        const x = bounds.left + baseX;
        const y = bounds.top + baseY;
        const usable = (
          bounds.width > 0
          && bounds.height > 0
          && x + bounds.width > 0
          && y + bounds.height > 0
          && y >= lastY + minDistance
          && y < maxY
        );

        if (usable) {
          lastY = y;
        }

        return {
          id,
          index,
          x,
          y,
          usable,
          text: node.textContent.trim().replace(/[\s\n]+/g, ' ').slice(0, 50),
        };
      })
      .filter(Boolean);
    return result;
  }

  let lastUpdate = 0;
  let updateTimer = null;
  function updateScrollLandmarks () {
    clearTimeout(updateTimer);
    const now = Date.now();
    if (now - lastUpdate < 1000) {
      updateTimer = setTimeout(updateScrollLandmarks, 1000 - (now - lastUpdate));
      return;
    }
    lastUpdate = now;
    __wm_scrollLandmarks = getScrollLandmarks();
    __wm_scrollIds = new Map(__wm_scrollLandmarks.map(x => [x.id, x]));
    // console.log(`Landmarks ${identifier}:`, __wm_scrollLandmarks);

    window.top.postMessage({
      from: identifier,
      type: '__wm_scroll_landmarks',
      landmarks: __wm_scrollLandmarks.filter(l => l.usable).map(l => l.id),
    }, appOrigin);
  }

  updateScrollLandmarks();
  window.addEventListener('load', updateScrollLandmarks);
  window.addEventListener('resize', updateScrollLandmarks);
  document.addEventListener('load', updateScrollLandmarks, true);
  document.addEventListener('DOMContentLoaded', () => {
    updateScrollLandmarks();
    // setInterval(updateScrollLandmarks, 10000);
    const observer = new MutationObserver(updateScrollLandmarks);
    observer.observe(document.body, { subtree: true, childList: true, attributes: true });
  });

}

/**
 * Convert a Date object to to a Wayback-Machine style timestamp string.
 * @param {Date} date A JS date object to convert
 * @returns String
 */
function createWaybackTimestamp (date) {
  return '' + date.getUTCFullYear()
    + twoDigit(date.getUTCMonth() + 1)
    + twoDigit(date.getUTCDate())
    + twoDigit(date.getUTCHours())
    + twoDigit(date.getUTCMinutes())
    + twoDigit(date.getUTCSeconds());
}

const PROTOCOL_PATTERN = /^[^/]+:\/\//;

/**
 * Create a URL that points to a Wayback Machine-archived version of another
 * URL near a particular date.
 * @param {String} originalUrl URL of the resource to get from the Wayback Machine
 * @param {Date|String} timestamp Date of the
 */
function createWaybackUrl (originalUrl, timestamp, baseUrl) {
  if (typeof timestamp !== 'string') {
    timestamp = createWaybackTimestamp(timestamp);
  }

  const url = resolveUrl(originalUrl, baseUrl);
  return `https://web.archive.org/web/${timestamp}id_/${url}`;
}

/**
 * Resolve a full URL from a relative one.
 * @param {String} url The URL to resolve
 * @param {String} baseUrl The base URL to resolve from
 */
function resolveUrl (url, baseUrl) {
  if (url.startsWith('//')) {
    return `https:${url}`;
  }
  else if (!PROTOCOL_PATTERN.test(url)) {
    const base = new URL(baseUrl);
    if (url.startsWith('/')) {
      return `${base.origin}${url}`;
    }
    else {
      const path = base.pathname.split('/').slice(0, -1).join('/');
      return `${base.origin}${path}/${url}`;
    }
  }
  return url;
}

function twoDigit (number) {
  return number.toString().padStart(2, '0');
}

function escapeHtml (text) {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}
