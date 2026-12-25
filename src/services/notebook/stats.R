# The trend statistics of HeraOculus, in base R.

tie_groups <- function(values, tolerance = 1e-10) {
  o <- order(values)
  v <- values[o]
  jump <- abs(diff(v)) > tolerance * pmax(1, abs(v[-1]), abs(v[-length(v)]))
  groups <- integer(length(v))
  groups[o] <- c(1, 1 + cumsum(jump))
  groups
}

# Mann-Kendall S and its variance, corrected for ties
kendall_s <- function(values) {
  g <- tie_groups(values)
  n <- length(g)
  signs <- sign(outer(g, g, function(a, b) b - a))
  ties <- table(g)
  c(s = sum(signs[upper.tri(signs)]), variance = (n * (n - 1) * (2 * n + 5) - sum(ties * (ties - 1) * (2 * ties + 5))) / 18)
}

# Slopes between all pairs of valid values, sorted (Theil-Sen)
pair_slopes <- function(values, times) {
  ok <- is.finite(values)
  v <- values[ok]
  t <- times[ok]
  pairs <- which(upper.tri(diag(length(v))), arr.ind = TRUE)
  sort((v[pairs[, 2]] - v[pairs[, 1]]) / (t[pairs[, 2]] - t[pairs[, 1]]))
}

# Lag-1 autocorrelation; pairs across a gap are skipped
lag1 <- function(values) {
  ok <- is.finite(values)
  centred <- values - mean(values[ok])
  products <- centred[-1] * centred[-length(centred)]
  pairs <- sum(is.finite(products))
  variance <- mean(centred[ok]^2)
  if (sum(ok) < 3 || pairs < 2 || variance <= 0) return(list(r = 0, pairs = pairs))
  r <- sum(products, na.rm = TRUE) / sum(ok) / variance
  list(r = max(-1, min(1, r)), pairs = pairs)
}

effective_n <- function(n, r) {
  r <- min(max(r, 0), 0.99)
  n * (1 - r) / (1 + r)
}

continuity <- function(s) s - sign(s)

# One value per year (NA where missing): slope per decade, 95% range and p, allowing for AR(1) persistence
yearly_trend <- function(values) {
  n <- sum(is.finite(values))
  index <- seq_along(values) - 1
  slopes <- pair_slopes(values, index)
  m <- length(slopes)
  l <- lag1(values - median(slopes) * index)
  r <- if (l$pairs > 1) l$r * (n - 1) / l$pairs else 0
  rho <- min(max((n * r + 2) / (n - 4), 0), 0.95)
  k <- 1:(n - 3)
  total <- sum((n - k) * (n - k - 1) * (n - k - 2) * 6 / pi * asin(rho^k / 2))
  factor <- 1 + 2 * total / (n * (n - 1) * (n - 2))
  df <- max(2, effective_n(n, rho) - 2)
  test <- kendall_s(values[is.finite(values)])
  p <- 2 * pt(-abs(continuity(test[["s"]])) / sqrt(max(test[["variance"]] * factor, 1e-9)), df)
  half <- qt(0.975, df) * sqrt(n * (n - 1) * (2 * n + 5) / 18 * factor)
  range <- approx(seq_len(m) - 1, slopes, c((m - half) / 2 - 1, (m + half) / 2), rule = 2)$y
  c(per_decade = 10 * median(slopes), low = 10 * range[1], high = 10 * range[2], p = p)
}

# Seasonal Kendall test on a years x 12 matrix, with the Hirsch & Slack (1984) covariance
seasonal_kendall <- function(grid) {
  years <- nrow(grid)
  s <- 0
  variance <- 0
  parts <- lapply(1:12, function(g) {
    present <- which(is.finite(grid[, g]))
    signs <- matrix(0, years, years)
    if (length(present) > 0) {
      groups <- tie_groups(grid[present, g])
      signs[present, present] <- sign(outer(groups, groups, function(a, b) b - a))
    }
    list(n = length(present), signs = signs, ranks = (length(present) + 1 + colSums(signs)) / 2)
  })
  for (g in 1:12) if (parts[[g]]$n >= 2) {
    test <- kendall_s(grid[is.finite(grid[, g]), g])
    s <- s + test[["s"]]
    variance <- variance + test[["variance"]]
  }
  upper <- upper.tri(matrix(0, years, years))
  covariance <- 0
  for (g in 1:11) for (h in (g + 1):12) {
    a <- parts[[g]]
    b <- parts[[h]]
    if (a$n >= 2 && b$n >= 2) {
      covariance <- covariance + 2 * (sum(a$signs[upper] * b$signs[upper]) + 4 * sum(a$ranks * b$ranks) - years * (a$n + 1) * (b$n + 1)) / 3
    }
  }
  if (variance + covariance > 0) variance <- variance + covariance
  2 * pnorm(-abs(continuity(s)) / sqrt(max(variance, 1e-9)))
}

# Monthly values: least-squares trend of the anomalies with an AR(1)-widened range, and the seasonal Kendall p
monthly_trend <- function(months, values) {
  year <- as.integer(substr(months, 1, 4))
  month <- as.integer(substr(months, 6, 7))
  grid <- matrix(NA_real_, max(year) - min(year) + 1, 12)
  grid[cbind(year - min(year) + 1, month)] <- values
  slot <- (year - min(year)) * 12 + month
  normal <- sapply(1:12, function(m) mean(values[month == m & is.finite(values)]))
  anomaly <- round(values - normal[month], 6)
  ok <- is.finite(anomaly)
  t <- year + (month - 1) / 12
  n <- sum(ok)
  fit <- lm(anomaly[ok] ~ t[ok])
  slope <- unname(coef(fit)[2])
  error <- sqrt(sum(residuals(fit)^2) / (n - 2) / sum((t[ok] - mean(t[ok]))^2))
  rest <- rep(NA_real_, max(slot))
  rest[slot] <- anomaly - (slope * t + coef(fit)[1])
  df <- max(1, effective_n(n, lag1(rest)$r) - 2)
  margin <- qt(0.975, df) * error * sqrt((n - 2) / df)
  used <- unique(month[ok])
  p <- if (length(used) == 1) yearly_trend(grid[, used])[["p"]] else seasonal_kendall(grid)
  c(per_decade = 10 * slope, low = 10 * (slope - margin), high = 10 * (slope + margin), p = p)
}
