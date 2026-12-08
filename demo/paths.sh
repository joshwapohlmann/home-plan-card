# Where the demo scripts keep instance data, sourced by demo/start and demo/reset: the XDG base
# directories, each under home-plan/, never inside the checkout; the same as demo/paths.ts. An
# unset, empty or relative XDG variable falls back to its default under $HOME.
# [impl->dsn~instance-data-xdg~1]
hp_xdg() {
  case "${1-}" in
    /*) printf '%s' "$1" ;;
    *) printf '%s' "$HOME/$2" ;;
  esac
}
HP_CONFIG="$(hp_xdg "${XDG_CONFIG_HOME-}" .config)/home-plan"
HP_DATA="$(hp_xdg "${XDG_DATA_HOME-}" .local/share)/home-plan"
HP_STATE="$(hp_xdg "${XDG_STATE_HOME-}" .local/state)/home-plan"
HP_CACHE="$(hp_xdg "${XDG_CACHE_HOME-}" .cache)/home-plan"
HP_DEMO_CREDENTIALS="$HP_CONFIG/demo/credentials.json"
HP_DEMO_LISTEN="$HP_CONFIG/demo/listen"
HP_REAL_PLAN="$HP_DATA/real-plan.yaml"
HP_BACKUPS="$HP_DATA/backups"
HP_DEMO="$HP_DATA/demo"
HP_DEMO_CONFIG="$HP_DEMO/config"
HP_DEMO_REAL_CARD="$HP_DEMO/real-card.json"
