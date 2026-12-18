import { createMDX } from "fumadocs-mdx/next";

const withMDX = createMDX();

/** @type {import('next').NextConfig} */
const config = {
  output: "export",
  // Bunny Storage serves a directory's index.html but does not rewrite
  // extensionless paths, so emit /page/index.html and link to /page/.
  trailingSlash: true,
  images: {
    unoptimized: true,
  },
};

export default withMDX(config);
