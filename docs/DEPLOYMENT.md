# Deployment workflow

## Local development (office laptop)

1. Make changes in Cursor (or your editor).
2. Test locally (`npm test` / `npx tsc --noEmit` as appropriate).
3. Commit and push:

```bash
git add .
git commit -m "description"
git push origin main
```

## VPS deployment (one command)

```bash
ssh root@144.91.96.48
cd /opt/pie-v7
git pull origin main
bash deploy.sh
```

## `deploy.sh` (on the server at `/opt/pie-v7/deploy.sh`)

The existing script typically runs: TypeScript build, dashboard copy, `prisma generate`, `prisma migrate deploy`, and `pm2 restart` for the PIE process. Adjust only if your server layout differs.
