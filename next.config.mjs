/** @type {import('next').NextConfig} */
// PynBooking's paths end with "/" (POST /api-client/room/list/): no redirect
// may strip it, a POST must reach its route as it was sent.
const nextConfig = { reactStrictMode: true, poweredByHeader: false, skipTrailingSlashRedirect: true };
export default nextConfig;
