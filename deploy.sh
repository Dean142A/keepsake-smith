#!/bin/bash
# Prints the commands to deploy Keepsake Smith to your own server with Docker Compose.
# Usage: SERVER_IP=203.0.113.10 ./deploy.sh
set -euo pipefail

SERVER_IP="${SERVER_IP:?Set SERVER_IP to your server's address}"
REPO_URL="https://github.com/Dean142A/keepsake-smith.git"

echo "=========================================="
echo " Deploying Keepsake Smith to $SERVER_IP "
echo "=========================================="
echo ""
echo "Push your changes first (git push), then run these on the server:"
echo ""
echo "  1. ssh root@$SERVER_IP"
echo "  2. git clone $REPO_URL /var/www/keepsake || (cd /var/www/keepsake && git pull)"
echo "  3. cd /var/www/keepsake && docker-compose up --build -d"
