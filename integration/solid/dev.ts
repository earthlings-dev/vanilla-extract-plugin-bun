import page from './dev.html'
const server = Bun.serve({
  routes: { '/': page },
  hostname: '127.0.0.1',
  port: 0,
  development: { hmr: true },
})
console.log(server.url.href)
