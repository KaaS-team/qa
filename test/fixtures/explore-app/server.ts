/** A small multi-page app for the explore tests. */
import { createServer, type Server } from 'node:http';

const nav = '<nav><a href="/">Home</a> <a href="/products">Products</a> <a href="/about">About</a> <a href="/contact">Contact</a> <a href="/login">Sign in</a> <a href="/admin">Admin</a></nav>';
const page = (title: string, body: string) => `<!doctype html><html><head><title>${title}</title></head><body>${nav}${body}</body></html>`;

const pages: Record<string, string> = {
  '/': page('Home', '<h1>Acme shop</h1><a href="https://other.example.com/x">Partner</a><a href="/logo.png">Logo</a>'),
  '/products': page('Products', '<a href="/products/1">One</a> <a href="/products/2">Two</a> <a href="/products/3">Three</a>'),
  '/about': page('About', '<p>About us</p>'),
  '/contact': page('Contact', '<form method="post" action="/contact"><input name="email"><textarea name="message"></textarea><button>Send message</button></form>'),
  '/login': page('Sign in', '<form method="post" action="/login"><input name="email"><input type="password" name="password"><button>Sign in</button></form>'),
  '/orders/10': page('Order 10', '<button>Cancel order</button>'),
};

export function startApp(): Promise<{ server: Server; url: string }> {
  const server = createServer((req, res) => {
    const path = new URL(req.url ?? '/', 'http://x').pathname;
    if (path === '/admin') {
      res.writeHead(302, { location: '/login' }).end();
      return;
    }
    const m = /^\/products\/(\d+)$/.exec(path);
    const html = m ? page(`Product ${m[1]}`, '<h1>Product</h1><a href="/orders/10">Orders</a>') : pages[path];
    if (!html) {
      res.writeHead(404, { 'content-type': 'text/html' }).end('not found');
      return;
    }
    res.writeHead(200, { 'content-type': 'text/html' }).end(html);
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address() as { port: number };
      resolve({ server, url: `http://127.0.0.1:${addr.port}` });
    });
  });
}
