#!/bin/bash
# Deploy and update NanoClaw. Run directly on the VPS.
#
# Usage:
#   bash deploy/update_nanoclaw.sh setup     # First-time setup
#   bash deploy/update_nanoclaw.sh deploy    # Pull, build, restart
#   bash deploy/update_nanoclaw.sh backup    # Back up database and store
#   bash deploy/update_nanoclaw.sh restart   # Just restart the service
#   bash deploy/update_nanoclaw.sh status    # Show status of all services
#   bash deploy/update_nanoclaw.sh logs      # Tail nanoclaw logs

set -euo pipefail

PROJECT_DIR="/home/rob/Dev/nanoclaw"
SERVICE_NAME="nanoclaw"
BACKUP_DIR="$PROJECT_DIR/db/backups"

cd "$PROJECT_DIR"

setup() {
    echo "=== NanoClaw First-Time Setup ==="

    # System packages
    echo "[1/6] Installing system packages..."
    sudo apt update
    sudo apt install -y bubblewrap chromium fonts-liberation fonts-noto-cjk fonts-noto-color-emoji

    # Global npm packages
    echo "[2/6] Installing Claude Code CLI and agent-browser..."
    npm install -g @anthropic-ai/claude-code agent-browser

    # Project dependencies
    echo "[3/6] Installing project dependencies..."
    npm install
    npm run build

    # Agent runner
    echo "[4/6] Building agent runner..."
    cd container/agent-runner
    npm install
    npx tsc
    cd "$PROJECT_DIR"

    # Directory structure
    echo "[5/6] Creating directories..."
    mkdir -p groups/main logs data/{sessions,ipc} db db/backups

    # systemd service
    echo "[6/6] Installing systemd service..."
    sudo cp deploy/nanoclaw.service /etc/systemd/system/
    sudo systemctl daemon-reload
    sudo systemctl enable "$SERVICE_NAME"

    # logrotate
    sudo cp deploy/nanoclaw-logrotate.conf /etc/logrotate.d/nanoclaw

    # Stale log cleanup cron
    (crontab -l 2>/dev/null; echo "0 3 * * * find $PROJECT_DIR/groups/*/logs -name 'container-*.log' -mtime +7 -delete 2>/dev/null") | sort -u | crontab -

    echo ""
    echo "=== Setup complete ==="
    echo "Next steps:"
    echo "  1. Create .env with ANTHROPIC_API_KEY and TELEGRAM_BOT_TOKEN"
    echo "  2. Run: sudo systemctl start $SERVICE_NAME"
    echo "  3. Check: sudo systemctl status $SERVICE_NAME"
}

deploy() {
    echo "=== Deploying NanoClaw ==="

    # Backup first
    backup

    echo "[1/4] Pulling latest code..."
    git pull

    echo "[2/4] Installing dependencies..."
    npm install

    echo "[3/4] Building..."
    npm run build
    cd container/agent-runner
    npm install
    npx tsc
    cd "$PROJECT_DIR"

    echo "[4/4] Restarting service..."
    sudo systemctl restart "$SERVICE_NAME"

    echo ""
    echo "=== Deploy complete ==="
    sudo systemctl status "$SERVICE_NAME" --no-pager -l
}

backup() {
    echo "=== Backing up NanoClaw ==="
    mkdir -p "$BACKUP_DIR"
    local timestamp
    timestamp=$(date +%Y%m%d_%H%M%S)

    if [ -f db/nanoclaw.db ]; then
        cp db/nanoclaw.db "$BACKUP_DIR/nanoclaw_${timestamp}.db"
        echo "Database backed up to $BACKUP_DIR/nanoclaw_${timestamp}.db"
    fi

    if [ -d store ]; then
        tar czf "$BACKUP_DIR/store_${timestamp}.tar.gz" store/
        echo "Store backed up to $BACKUP_DIR/store_${timestamp}.tar.gz"
    fi

    # Keep only last 10 backups
    ls -t "$BACKUP_DIR"/nanoclaw_*.db 2>/dev/null | tail -n +11 | xargs -r rm
    ls -t "$BACKUP_DIR"/store_*.tar.gz 2>/dev/null | tail -n +11 | xargs -r rm
}

restart() {
    echo "Restarting NanoClaw..."
    sudo systemctl restart "$SERVICE_NAME"
    sudo systemctl status "$SERVICE_NAME" --no-pager -l
}

status() {
    echo "=== Service Status ==="
    for svc in nanoclaw satring lnbits phoenixd; do
        printf "%-12s " "$svc:"
        systemctl is-active "$svc" 2>/dev/null || echo "not found"
    done
    echo ""
    echo "=== Resources ==="
    free -h | head -2
    df -h / | tail -1
}

logs() {
    journalctl -u "$SERVICE_NAME" -f --no-pager
}

# Main
case "${1:-}" in
    setup)   setup ;;
    deploy)  deploy ;;
    backup)  backup ;;
    restart) restart ;;
    status)  status ;;
    logs)    logs ;;
    *)
        echo "Usage: $0 {setup|deploy|backup|restart|status|logs}"
        exit 1
        ;;
esac
