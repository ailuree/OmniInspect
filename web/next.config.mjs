export default {
  experimental: { proxyClientMaxBodySize: '48mb' },
  async rewrites() {
    return [
      { source: "/api/:path*", destination: "http://127.0.0.1:8017/:path*" },
    ];
  },
};
