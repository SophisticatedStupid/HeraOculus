# Test script
# Exported from HeraOculus on DATE. Needs only base R. The data are inside this file.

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

compare <- function(table, checks) {
  do.call(rbind, lapply(checks, function(c) {
    if (c$method == "monthly") {
      mine <- monthly_trend(as.character(table[[1]]), table[[c$position]])
    } else {
      years <- min(table[[1]]):max(table[[1]])
      mine <- yearly_trend(table[[c$position]][match(years, table[[1]])])
    }
    app <- c(c$per_decade, c$low, c$high)
    same <- all(abs(mine[1:3] - app) <= 0.01 * (abs(c$high - c$low) + 0.002) + 0.0006) && abs(mine[["p"]] - c$p) < 0.002
    data.frame(column = c$column, app = c$per_decade, recomputed = mine[["per_decade"]], low_95 = mine[["low"]], high_95 = mine[["high"]], p = mine[["p"]], p_app = c$p, agrees = same)
  }))
}

# ---- 1. Trend: Surface Air Temperature (2-Meter), Test "place" 1 ----
# Surface Air Temperature (2-Meter) rises by 0.62 °C per decade.
# Best estimate: +0.62 °C per decade, 95% range +0.19 to +1.06, p = 0.004, 1990-01 to 2014-12.
# Data: Test source; version not stated
table_1 <- read.csv(text = c(
  "Month,Surface Air Temperature (2-Meter) (°C),Difference from the usual month,Place,Data_Source,Data_Version,Downloaded_On",
  "1990-01,28.28528595260357,0.319963,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "1990-02,28.43587710648055,-1.288286,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "1990-03,30.030693028942327,-0.519563,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "1990-04,29.28468034648505,-1.274099,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "1990-05,29.764049540949564,0.8582,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "1990-06,26.31241716836519,-0.063924,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "1990-07,24.965978676386406,1.474162,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "1990-08,20.08361965221833,-1.119848,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "1990-09,20.36381791718291,-0.064753,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "1990-10,21.164447675752303,-0.177713,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "1990-11,20.836979958598853,-2.092735,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "1990-12,23.641527838344828,-1.465916,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "1991-01,25.131259177406445,-2.834064,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "1991-02,26.430287517076277,-3.293876,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "1991-03,28.449193571965925,-2.101062,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "1991-04,29.582602742153743,-0.976177,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "1991-05,30.616721656062605,1.710872,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "1991-06,27.67256674251925,1.296226,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "1991-07,25.02918283251285,1.537366,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "1991-08,22.377749583628542,1.174282,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "1991-09,22.304117075520384,1.875546,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "1991-10,20.961948277613704,-0.380212,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "1991-11,22.192176368964745,-0.737539,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "1991-12,24.235789325491837,-0.871655,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "1992-01,24.63347360461779,-3.331849,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "1992-02,26.78480859744976,-2.939355,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "1992-03,28.79745426266015,-1.752801,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "1992-04,30.424062530374403,-0.134717,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "1992-05,30.379500651067953,1.473651,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "1992-06,28.25745846565901,1.881117,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "1992-07,24.775934626649434,1.284118,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "1992-08,21.832842483960405,0.629375,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "1992-09,20.231891900743594,-0.196679,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "1992-10,21.356230333884724,0.01407,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "1992-11,21.96754936626133,-0.962166,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "1992-12,22.65866624260168,-2.448778,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "1993-01,26.821830981307713,-1.143492,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "1993-02,27.584477778667118,-2.139686,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "1993-03,29.825168842372804,-0.725087,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "1993-04,30.295635057211506,-0.263144,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "1993-05,29.731451940181838,0.825602,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "1993-06,26.371506170360153,-0.004835,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "1993-07,23.857360760085932,0.365544,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "1993-08,21.715223084769647,0.511756,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "1993-09,20.391767262169747,-0.036804,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "1993-10,19.555567262482548,-1.786593,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "1993-11,19.44992828903731,-3.479787,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "1993-12,22.990721601233563,-2.116722,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "1994-01,26.456320459806676,-1.509002,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "1994-02,27.18443899725078,-2.539725,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "1994-03,28.230150774918837,-2.320105,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "1994-04,30.07027423518518,-0.488505,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "1994-05,27.38412643041624,-1.521723,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "1994-06,26.86160147059196,0.48526,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "1994-07,23.29163120944623,-0.200185,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "1994-08,21.531247665769207,0.32778,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "1994-09,21.147372179454994,0.718801,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "1994-10,21.138125710540816,-0.204035,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "1994-11,22.246664329638797,-0.683051,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "1994-12,24.498072780810993,-0.609371,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "1995-01,26.264505841717188,-1.700817,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "1995-02,25.635439450155488,-4.088724,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "1995-03,27.901352642272943,-2.648903,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "1995-04,29.216299379554034,-1.34248,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "1995-05,27.87807136437839,-1.027778,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "1995-06,26.10553638303244,-0.270805,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "1995-07,23.164321936536314,-0.327495,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "1995-08,20.404731353049655,-0.798736,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "1995-09,20.487474293135055,0.058903,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "1995-10,20.947296043765803,-0.394864,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "1995-11,22.814945810621055,-0.114769,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "1995-12,25.000564253867097,-0.10688,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "1996-01,26.812255279233874,-1.153068,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "1996-02,27.094985947990445,-2.629178,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "1996-03,27.66935961886944,-2.880896,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "1996-04,30.25250098575152,-0.306279,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "1996-05,29.727938229720543,0.822089,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "1996-06,26.20286372097283,-0.173477,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "1996-07,22.792350738985704,-0.699466,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "1996-08,21.576258615603884,0.372791,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "1996-09,18.753701872544617,-1.674869,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "1996-10,19.98383093931514,-1.358329,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "1996-11,23.64418860637735,0.714474,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "1996-12,25.718299947422455,0.610856,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "1997-01,27.159472373290534,-0.805851,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "1997-02,30.67115587760247,0.946992,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "1997-03,32.27645503163499,1.726199,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "1997-04,29.799079266068528,-0.7597,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "1997-05,29.901903267563984,0.996054,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "1997-06,26.587068367656762,0.210727,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "1997-07,22.730031765804675,-0.761785,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "1997-08,21.808653856043186,0.605186,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "1997-09,20.76518452944245,0.336613,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "1997-10,21.422254956798092,0.080095,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "1997-11,23.379254603766462,0.44954,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "1997-12,23.671002066713026,-1.436442,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "1998-01,26.939400945908883,-1.025922,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "1998-02,28.384433656357533,-1.33973,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "1998-03,29.792054480876676,-0.758201,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "1998-04,30.6286567965475,0.069877,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "1998-05,28.90174685160583,-0.004103,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "1998-06,26.843051935988576,0.466711,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "1998-07,24.05572635496921,0.56391,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "1998-08,20.763246906926092,-0.44022,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "1998-09,18.261172530956863,-2.167399,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "1998-10,20.274567685130304,-1.067593,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "1998-11,21.699443871498385,-1.230271,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "1998-12,24.07327979354063,-1.034164,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "1999-01,26.65249228754854,-1.312831,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "1999-02,29.800498527908612,0.076335,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "1999-03,30.23868919317115,-0.311566,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "1999-04,31.374344521964353,0.815565,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "1999-05,28.644788742703554,-0.261061,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "1999-06,26.11857722014364,-0.257764,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "1999-07,25.340164108583586,1.848348,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "1999-08,22.925635770664787,1.722168,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "1999-09,21.926254097172283,1.497683,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "1999-10,22.71483740267669,1.372677,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "1999-11,21.555889388310444,-1.373826,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "1999-12,22.732043198526448,-2.375401,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "2000-01,25.800688126027158,-2.164635,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "2000-02,29.098483926585608,-0.62568,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "2000-03,30.722528264660294,0.172273,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "2000-04,30.464573262869475,-0.094206,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "2000-05,28.22830676503188,-0.677543,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "2000-06,30.06770165616792,3.691361,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "2000-07,25.613774585743045,2.121958,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "2000-08,21.334996786753912,0.131529,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "2000-09,20.106374859480937,-0.322196,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "2000-10,21.563144686418894,0.220984,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "2000-11,23.152736243218648,0.223021,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "2000-12,27.062695841695273,1.955252,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "2001-01,28.032383218131862,0.06706,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "2001-02,30.24191019894102,0.517747,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "2001-03,29.243618487485715,-1.306637,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "2001-04,29.957222391139776,-0.601557,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "2001-05,28.45705145927126,-0.448798,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "2001-06,26.077954828937024,-0.298386,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "2001-07,23.828448266789355,0.336632,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "2001-08,21.49579547079199,0.292328,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "2001-09,22.418404046078695,1.989833,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "2001-10,23.708220136342494,2.36606,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "2001-11,24.671829419556143,1.742114,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "2001-12,24.45725126857796,-0.650193,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "2002-01,27.78195389970518,-0.183369,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "2002-02,30.109429025463328,0.385266,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "2002-03,30.889673693893297,0.339418,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "2002-04,31.810704716514742,1.251925,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "2002-05,28.326783135844,-0.579066,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "2002-06,26.36399556829324,-0.012345,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "2002-07,23.797191021137852,0.305375,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "2002-08,21.15089522565234,-0.052572,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "2002-09,18.54284209710029,-1.885729,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "2002-10,19.345742235176278,-1.996418,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "2002-11,22.531795562032787,-0.397919,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "2002-12,24.38848460506516,-0.718959,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "2003-01,26.473787205120775,-1.491536,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "2003-02,28.737608564732454,-0.986555,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "2003-03,31.24928791230121,0.699032,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "2003-04,31.344173808944504,0.785394,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "2003-05,28.57634557274227,-0.329504,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "2003-06,25.87280041356289,-0.503541,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "2003-07,21.530441351992295,-1.961375,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "2003-08,19.325488125128274,-1.877979,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "2003-09,18.607388841131442,-1.821183,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "2003-10,19.078013624035457,-2.264147,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "2003-11,20.610844326884994,-2.318871,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "2003-12,23.35180408571549,-1.75564,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "2004-01,28.384696326921226,0.419373,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "2004-02,30.140854908056482,0.416691,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "2004-03,30.50954913877365,-0.040707,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "2004-04,30.004899660203805,-0.55388,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "2004-05,29.20051481443452,0.294665,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "2004-06,27.591157840090368,1.214817,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "2004-07,22.862467917253223,-0.629349,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "2004-08,20.697668241209467,-0.505799,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "2004-09,19.335267358556877,-1.093304,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "2004-10,20.773760176614395,-0.5684,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "2004-11,22.38234232189819,-0.547373,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "2004-12,24.194544146448877,-0.9129,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "2005-01,28.101137690970766,0.135815,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "2005-02,29.077464466013854,-0.646699,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "2005-03,31.32650790490539,0.776252,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "2005-04,32.11626340045542,1.557484,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "2005-05,30.35655302768742,1.450703,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "2005-06,26.12526431505058,-0.251077,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "2005-07,24.18661434019581,0.694798,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "2005-08,21.471907471768375,0.26844,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "2005-09,20.08795317554663,-0.340618,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "2005-10,21.174829376047906,-0.167331,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "2005-11,23.166993784813794,0.237279,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "2005-12,25.84491389778985,0.73747,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "2006-01,30.286391542537032,2.321069,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "2006-02,32.25296116284822,2.528798,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "2006-03,33.51154252521133,2.961287,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "2006-04,31.545688787055997,0.986909,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "2006-05,30.356021180647076,1.450172,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "2006-06,25.855253394718638,-0.521088,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "2006-07,21.15463906004797,-2.337177,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "2006-08,20.778603002431904,-0.424864,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "2006-09,19.614398923555076,-0.814172,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "2006-10,20.808101062207932,-0.534059,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "2006-11,22.947566533069235,0.017852,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "2006-12,25.376322535210388,0.268879,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "2007-01,27.94200392861005,-0.023319,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "2007-02,32.51096295007923,2.786799,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "2007-03,32.24902165900952,1.698766,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "2007-04,32.510564672406424,1.951785,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "2007-05,30.711160397197727,1.805311,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "2007-06,26.766226526206193,0.389885,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "2007-07,21.40151774578139,-2.090299,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "2007-08,19.390766665093246,-1.812701,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "2007-09,20.703651294223704,0.27508,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "2007-10,22.491778747463187,1.149618,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "2007-11,23.378548301228694,0.448833,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "2007-12,25.726813847901138,0.61937,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "2008-01,30.905443225079882,2.94012,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "2008-02,32.704954461922135,2.980791,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "2008-03,32.6931878684511,2.142932,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "2008-04,29.650367426776906,-0.908412,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "2008-05,27.90692923318574,-0.99892,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "2008-06,24.681713689498515,-1.694627,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "2008-07,24.608801776832493,1.116985,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "2008-08,22.349466226063807,1.145999,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "2008-09,20.425566385459668,-0.003005,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "2008-10,22.376020111804237,1.03386,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "2008-11,25.24766482113818,2.31795,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "2008-12,27.962942521078848,2.855499,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "2009-01,29.711525940091146,1.746203,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "2009-02,29.557226355274214,-0.166937,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "2009-03,31.06837825339889,0.518123,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "2009-04,30.285986673239687,-0.272793,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "2009-05,27.411815404435153,-1.494034,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "2009-06,24.405683040062975,-1.970658,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "2009-07,23.115553061072482,-0.376263,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "2009-08,19.54889507554354,-1.654572,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "2009-09,21.628471732131143,1.1999,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "2009-10,21.472632260890858,0.130472,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "2009-11,23.027615126677492,0.0979,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "2009-12,26.937570815911695,1.830127,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "2010-01,31.30800805124943,3.342685,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "2010-02,34.183733611150295,4.45957,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "2010-03,32.98924203232292,2.438986,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "2010-04,31.075887393216625,0.517108,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "2010-05,28.721463450254767,-0.184386,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "2010-06,25.825083037920532,-0.551258,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "2010-07,22.91418619654756,-0.57763,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "2010-08,22.203042296738225,0.999575,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "2010-09,21.908935739014055,1.480364,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "2010-10,22.036533525027277,0.694373,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "2010-11,23.616899108145144,0.687184,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "2010-12,26.80297724716056,1.695533,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "2011-01,29.76718141226864,1.801858,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "2011-02,31.530326368034483,1.806163,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "2011-03,30.197655773831443,-0.3526,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "2011-04,31.556953055930716,0.998174,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "2011-05,27.84704635105624,-1.058803,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "2011-06,25.759818996244256,-0.616522,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "2011-07,23.05742386285381,-0.434393,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "2011-08,22.69974473530896,1.496277,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "2011-09,20.67043489377204,0.241864,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "2011-10,22.813630618623073,1.47147,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "2011-11,26.079518003709374,3.149803,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "2011-12,27.384103940288096,2.27666,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "2012-01,29.613046224249523,1.647723,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "2012-02,31.906578630338256,2.182415,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "2012-03,32.96035475798165,2.410099,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "2012-04,30.93227578954335,0.373496,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "2012-05,29.977389567137614,1.07154,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "2012-06,26.95715406683178,0.580813,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "2012-07,24.728715757388404,1.236899,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "2012-08,22.05973131932048,0.856264,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "2012-09,21.097011163720765,0.66844,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "2012-10,21.76142537729157,0.419265,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "2012-11,24.447894165864522,1.518179,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "2012-12,27.082552644355527,1.975109,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "2013-01,30.849161397250136,2.883838,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "2013-02,31.05184114547307,1.327678,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "2013-03,30.130486842440263,-0.419769,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "2013-04,29.544043017864862,-1.014737,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "2013-05,25.606446524869455,-3.299403,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "2013-06,23.811115191597203,-2.565226,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "2013-07,22.685132348344286,-0.806684,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "2013-08,20.82400822572936,-0.379459,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "2013-09,21.76872997630473,1.340159,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "2013-10,22.546633245818736,1.204473,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "2013-11,23.733799532996926,0.804085,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "2013-12,24.850290170068995,-0.257154,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "2014-01,29.019367947301827,1.054045,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "2014-02,31.99334857031105,2.269185,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "2014-03,30.804784712263015,0.254529,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "2014-04,30.24174869743952,-0.317031,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "2014-05,28.032114166516852,-0.873735,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "2014-06,25.91495601408352,-0.461385,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "2014-07,21.807820658975604,-1.683996,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "2014-08,19.736466848693965,-1.467001,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "2014-09,19.166099442969184,-1.262472,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "2014-10,22.084435193805977,0.742275,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "2014-11,24.459805431158188,1.530091,\"Test \"\"place\"\" 1\",Test source,not stated by source,",
  "2014-12,27.04286397864893,1.93542,\"Test \"\"place\"\" 1\",Test source,not stated by source,"
), check.names = FALSE)
result_1 <- compare(table_1, list(
  list(column = "Surface Air Temperature (2-Meter) (°C)", position = 2, method = "monthly", per_decade = 0.62491, low = 0.19357, high = 1.05625, p = 0.0043)
))
print(result_1)

# ---- 2. Trend: Surface Air Temperature (2-Meter), Test "place" 2 ----
# Surface Air Temperature (2-Meter) shows no clear trend.
# Best estimate: -0.035 °C per decade, 95% range -0.446 to +0.377, p = 0.779, 1990-01 to 2014-03.
# Data: Test source; version not stated
table_2 <- read.csv(text = c(
  "Month,Surface Air Temperature (2-Meter) (°C),Difference from the usual month,Place,Data_Source,Data_Version,Downloaded_On",
  "1990-01,24.61395307966573,-2.298756,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "1990-02,28.324255170835183,-0.943176,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "1990-03,27.59066741850415,-2.3296,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "1990-04,27.761513933484313,-1.550877,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "1990-05,29.159899090347366,1.272518,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "1990-06,,,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "1990-07,26.060203696466086,2.982175,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "1990-08,24.957927329670646,3.723176,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "1990-09,23.343915360798757,3.009652,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "1990-10,21.851559816233667,1.525523,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "1990-11,21.243634927214877,-0.692555,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "1990-12,24.074856854763635,-0.490599,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "1991-01,26.694071052577733,-0.218638,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "1991-02,27.762769318076575,-1.504662,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "1991-03,28.981823211994286,-0.938444,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "1991-04,29.154339693836302,-0.158051,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "1991-05,29.735965092756977,1.848584,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "1991-06,26.87745944509299,1.177949,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "1991-07,22.921781188164562,-0.156248,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "1991-08,21.33996696452482,0.105216,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "1991-09,21.22956860963282,0.895305,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "1991-10,19.081836310550294,-1.244201,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "1991-11,,,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "1991-12,23.214641301665985,-1.350815,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "1992-01,26.313346377768486,-0.599363,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "1992-02,29.360097118594197,0.092666,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "1992-03,29.121751421040027,-0.798516,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "1992-04,29.39440755823991,0.082016,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "1992-05,28.897196734301012,1.009816,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "1992-06,27.494610050334863,1.7951,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "1992-07,25.413952542458087,2.335923,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "1992-08,20.862686507296207,-0.372065,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "1992-09,20.06024885418441,-0.274015,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "1992-10,20.28441128439376,-0.041626,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "1992-11,21.33318016002364,-0.603009,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "1992-12,23.544813106191455,-1.020643,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "1993-01,26.30870700614091,-0.604002,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "1993-02,30.47462269935883,1.207192,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "1993-03,31.246243310977363,1.325976,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "1993-04,,,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "1993-05,28.89856093299035,1.01118,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "1993-06,25.056041046039795,-0.643469,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "1993-07,23.412487147470642,0.334458,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "1993-08,20.33659872021527,-0.898153,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "1993-09,19.572675504154546,-0.761588,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "1993-10,18.683902515317936,-1.642134,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "1993-11,21.16807014107782,-0.768119,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "1993-12,22.490125422567683,-2.075331,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "1994-01,25.105325093771256,-1.807384,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "1994-02,28.320936177462944,-0.946495,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "1994-03,31.85866278389711,1.938396,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "1994-04,30.412999027923796,1.100608,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "1994-05,30.119598281236627,2.232217,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "1994-06,28.36262087155919,2.66311,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "1994-07,27.336609900973937,4.258581,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "1994-08,22.984601645392576,1.74985,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "1994-09,,,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "1994-10,19.871539803968595,-0.454497,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "1994-11,19.673640330078054,-2.262549,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "1994-12,22.41349727440818,-2.151959,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "1995-01,23.648059913980873,-3.26465,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "1995-02,28.614481284126214,-0.65295,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "1995-03,27.78889555794658,-2.131372,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "1995-04,28.466497829765807,-0.845893,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "1995-05,27.15960044541734,-0.727781,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "1995-06,25.625271274181742,-0.074239,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "1995-07,22.562365072676542,-0.515664,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "1995-08,21.099147606695954,-0.135604,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "1995-09,19.94617953115786,-0.388084,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "1995-10,19.24311802286814,-1.082919,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "1995-11,22.3664745147097,0.430285,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "1995-12,23.349608881765153,-1.215847,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "1996-01,26.065740322341693,-0.846969,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "1996-02,,,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "1996-03,31.467744664685014,1.547477,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "1996-04,31.100482370616835,1.788091,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "1996-05,27.98741156190229,0.10003,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "1996-06,26.126305740990837,0.426795,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "1996-07,23.20156500430379,0.123536,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "1996-08,19.940566913041458,-1.294184,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "1996-09,20.518553656868708,0.18429,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "1996-10,19.67474482340386,-0.651292,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "1996-11,21.894340860930996,-0.041849,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "1996-12,23.694366781633395,-0.87109,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "1997-01,26.414931533652812,-0.497778,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "1997-02,28.784859606481668,-0.482571,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "1997-03,29.142679249290726,-0.777588,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "1997-04,29.29741686146553,-0.014974,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "1997-05,28.18524844101162,0.297867,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "1997-06,27.078138791931924,1.378628,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "1997-07,,,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "1997-08,22.678829693265538,1.444078,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "1997-09,19.36755754400488,-0.966706,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "1997-10,20.34124426442578,0.015207,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "1997-11,21.325106402808863,-0.611083,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "1997-12,23.972833476159263,-0.592623,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "1998-01,25.247796471431577,-1.664913,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "1998-02,29.050660295358316,-0.216771,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "1998-03,30.045909509558548,0.125642,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "1998-04,29.624946978133366,0.312556,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "1998-05,27.251873287810096,-0.635508,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "1998-06,25.800608649312412,0.101098,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "1998-07,22.675958792290054,-0.40207,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "1998-08,23.16279466547111,1.928043,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "1998-09,21.861480309819896,1.527217,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "1998-10,21.09866036122883,0.772624,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "1998-11,21.517417379454297,-0.418772,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "1998-12,,,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "1999-01,25.22074921678921,-1.69196,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "1999-02,29.213306312512195,-0.054125,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "1999-03,30.837606054793053,0.917339,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "1999-04,30.522509765291595,1.210119,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "1999-05,30.048482785133743,2.161102,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "1999-06,25.936363579344185,0.236853,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "1999-07,24.084114594584733,1.006085,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "1999-08,21.74233330368864,0.507582,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "1999-09,19.943096530001046,-0.391167,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "1999-10,20.62123806629267,0.295201,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "1999-11,22.87387978814919,0.93769,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "1999-12,25.545704784825638,0.980248,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "2000-01,27.90609921971115,0.99339,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "2000-02,29.13903418899324,-0.128397,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "2000-03,29.393524422091122,-0.526743,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "2000-04,29.445217763698412,0.132827,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "2000-05,,,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "2000-06,29.60362565100984,3.904115,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "2000-07,24.11131541111086,1.033286,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "2000-08,22.062175718041402,0.827424,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "2000-09,19.60412554006629,-0.730138,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "2000-10,19.445616242148027,-0.880421,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "2000-11,20.646887040774324,-1.289303,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "2000-12,24.53208972552062,-0.033367,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "2001-01,26.873397153938534,-0.039312,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "2001-02,27.759685171305144,-1.507746,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "2001-03,29.711330796982253,-0.208936,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "2001-04,29.909344312734692,0.596953,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "2001-05,27.57092657228452,-0.316455,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "2001-06,24.21358951218882,-1.485921,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "2001-07,21.40840794683995,-1.669621,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "2001-08,19.665419104884506,-1.569332,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "2001-09,20.706455065013696,0.372192,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "2001-10,,,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "2001-11,22.00298470941157,0.066795,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "2001-12,24.825857285791535,0.260401,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "2002-01,26.0711341094241,-0.841575,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "2002-02,28.18617119217005,-1.08126,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "2002-03,29.34745007595873,-0.572817,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "2002-04,29.65731424991153,0.344923,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "2002-05,27.875391206908187,-0.01199,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "2002-06,24.36934813071894,-1.330162,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "2002-07,21.039914168367627,-2.038115,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "2002-08,19.835717405685028,-1.399034,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "2002-09,20.14804012406416,-0.186223,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "2002-10,19.668764250298015,-0.657273,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "2002-11,21.809204644517145,-0.126985,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "2002-12,25.43795145868155,0.872495,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "2003-01,28.477674898411756,1.564965,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "2003-02,29.02018564912746,-0.247245,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "2003-03,,,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "2003-04,29.131830862583836,-0.18056,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "2003-05,28.40074743607658,0.513366,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "2003-06,24.872929690735333,-0.826581,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "2003-07,24.10471374196585,1.026685,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "2003-08,21.93915347174472,0.704402,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "2003-09,22.205484224943493,1.871221,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "2003-10,21.520433020744658,1.194396,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "2003-11,23.250660035834784,1.31447,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "2003-12,25.230493921720264,0.665038,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "2004-01,28.091624914985722,1.178915,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "2004-02,28.82810322363724,-0.439328,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "2004-03,28.94695947965229,-0.973308,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "2004-04,26.368464023879596,-2.943927,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "2004-05,27.171515777255774,-0.715865,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "2004-06,25.27915347067245,-0.420357,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "2004-07,23.554858800554676,0.47683,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "2004-08,,,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "2004-09,19.799458359967158,-0.534805,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "2004-10,20.39089020786745,0.064853,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "2004-11,21.680030932717457,-0.256159,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "2004-12,26.62722907873151,2.061773,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "2005-01,29.153772005591662,2.241063,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "2005-02,29.905250995605815,0.63782,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "2005-03,31.445805651705534,1.525538,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "2005-04,31.16167002583818,1.849279,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "2005-05,28.033605214803984,0.146224,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "2005-06,26.48933257548208,0.789822,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "2005-07,24.189491026512044,1.111462,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "2005-08,20.222874928330626,-1.011876,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "2005-09,20.684021487839445,0.349758,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "2005-10,19.088305944743976,-1.237731,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "2005-11,21.54647655272188,-0.389713,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "2005-12,23.4386932190356,-1.126763,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "2006-01,,,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "2006-02,29.74922667004701,0.481796,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "2006-03,30.72975071603156,0.809484,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "2006-04,28.613367250952376,-0.699024,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "2006-05,27.630504406930132,-0.256877,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "2006-06,26.8596838612097,1.160173,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "2006-07,25.103864647195287,2.025836,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "2006-08,21.318897800036265,0.084146,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "2006-09,20.32968930089046,-0.004574,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "2006-10,19.571597600998317,-0.754439,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "2006-11,19.931521593400273,-2.004668,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "2006-12,23.763281897033856,-0.802174,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "2007-01,25.920548553315363,-0.992161,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "2007-02,29.298449798207034,0.031019,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "2007-03,27.55368720742525,-2.36658,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "2007-04,28.99089832183428,-0.321493,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "2007-05,26.350025216468573,-1.537356,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "2007-06,,,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "2007-07,23.58855370220835,0.510525,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "2007-08,21.605572285116985,0.370821,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "2007-09,20.385330391401528,0.051067,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "2007-10,20.478853005128748,0.152816,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "2007-11,23.35291198167048,1.416722,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "2007-12,24.856148637212073,0.290692,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "2008-01,29.597409325728247,2.6847,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "2008-02,32.620924111096514,3.353493,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "2008-03,32.324051011326624,2.403784,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "2008-04,31.051803996669044,1.739413,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "2008-05,26.206683663338374,-1.680697,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "2008-06,25.41910588575629,-0.280405,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "2008-07,22.637221170258208,-0.440808,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "2008-08,20.479505406430935,-0.755246,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "2008-09,20.132748718259617,-0.201515,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "2008-10,20.94236805194363,0.616331,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "2008-11,,,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "2008-12,25.99505648701051,1.4296,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "2009-01,27.844924019533384,0.932215,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "2009-02,30.207202786005926,0.939772,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "2009-03,30.57518848611218,0.654921,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "2009-04,28.16228933062698,-1.150102,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "2009-05,27.711124508838626,-0.176257,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "2009-06,24.245775214664395,-1.453735,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "2009-07,20.43608217114407,-2.641947,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "2009-08,21.044285986120755,-0.190465,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "2009-09,18.57592545410153,-1.758338,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "2009-10,21.450766189986663,1.124729,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "2009-11,21.934277454237666,-0.001912,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "2009-12,24.714335273124256,0.148879,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "2010-01,29.1565779661407,2.243869,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "2010-02,31.446027309576152,2.178596,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "2010-03,30.720606660942433,0.800339,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "2010-04,,,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "2010-05,26.01123441246519,-1.876147,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "2010-06,23.847138666854185,-1.852372,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "2010-07,20.724131116470367,-2.353898,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "2010-08,20.7968492988389,-0.437902,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "2010-09,19.11380779258302,-1.220456,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "2010-10,19.93655309309397,-0.389484,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "2010-11,22.54339432506228,0.607205,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "2010-12,24.221524467843746,-0.343932,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "2011-01,26.62160637315514,-0.291103,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "2011-02,28.40300173355145,-0.864429,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "2011-03,28.320298969410782,-1.599968,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "2011-04,29.378784622929437,0.066394,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "2011-05,27.000596603925835,-0.886784,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "2011-06,24.86901132684934,-0.830499,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "2011-07,20.426362684910313,-2.651666,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "2011-08,19.709154594013896,-1.525597,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "2011-09,,,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "2011-10,22.053476241828484,1.727439,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "2011-11,24.25143505728626,2.315245,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "2011-12,26.198190429912366,1.632734,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "2012-01,27.934563464909612,1.021854,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "2012-02,28.824391874981195,-0.443039,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "2012-03,30.003488581234556,0.083221,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "2012-04,28.411101544825808,-0.90129,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "2012-05,26.431953229731505,-1.455428,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "2012-06,22.867473595083275,-2.832037,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "2012-07,21.737513089446477,-1.340516,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "2012-08,20.211754735286227,-1.022997,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "2012-09,19.776962343705208,-0.557301,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "2012-10,21.88721703393092,1.56118,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "2012-11,23.030851158349165,1.094662,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "2012-12,25.151017823039982,0.585562,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "2013-01,28.415475347893533,1.502766,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "2013-02,,,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "2013-03,31.629215452557737,1.708948,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "2013-04,28.855403739318216,-0.456987,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "2013-05,27.571620384485627,-0.315761,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "2013-06,24.095642469358925,-1.603868,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "2013-07,20.063201669486872,-3.014827,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "2013-08,20.402468008832884,-0.832283,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "2013-09,20.048469427765035,-0.285794,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "2013-10,20.31175057456811,-0.014286,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "2013-11,23.219790731717207,1.283601,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "2013-12,27.713177483371826,3.147721,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "2014-01,28.207539538849854,1.29483,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "2014-02,29.857272513337474,0.589841,\"Test \"\"place\"\" 2\",Test source,not stated by source,",
  "2014-03,29.303071365028934,-0.617196,\"Test \"\"place\"\" 2\",Test source,not stated by source,"
), check.names = FALSE)
result_2 <- compare(table_2, list(
  list(column = "Surface Air Temperature (2-Meter) (°C)", position = 2, method = "monthly", per_decade = -0.03453, low = -0.44618, high = 0.37712, p = 0.7788)
))
print(result_2)

# ---- 3. Trend: Surface Air Temperature (2-Meter), Test "place" 3 ----
# Surface Air Temperature (2-Meter) shows no clear trend.
# Best estimate: -0.86 °C per decade, 95% range -1.65 to -0.07, p = 0.095, 1990-07 to 2014-07.
# Data: Test source; version not stated
table_3 <- read.csv(text = c(
  "Month,Surface Air Temperature (2-Meter) (°C),Difference from the usual month,Place,Data_Source,Data_Version,Downloaded_On",
  "1990-07,25.331623702759924,0.899729,\"Test \"\"place\"\" 3\",Test source,not stated by source,",
  "1991-07,25.944226805530423,1.512332,\"Test \"\"place\"\" 3\",Test source,not stated by source,",
  "1992-07,23.773395833796673,-0.658499,\"Test \"\"place\"\" 3\",Test source,not stated by source,",
  "1993-07,26.393583056920292,1.961688,\"Test \"\"place\"\" 3\",Test source,not stated by source,",
  "1994-07,24.03487855728185,-0.397016,\"Test \"\"place\"\" 3\",Test source,not stated by source,",
  "1995-07,26.654424082229518,2.222529,\"Test \"\"place\"\" 3\",Test source,not stated by source,",
  "1996-07,25.82180014022718,1.389905,\"Test \"\"place\"\" 3\",Test source,not stated by source,",
  "1997-07,22.414226376388033,-2.017669,\"Test \"\"place\"\" 3\",Test source,not stated by source,",
  "1998-07,25.542141718671353,1.110247,\"Test \"\"place\"\" 3\",Test source,not stated by source,",
  "1999-07,25.65013606038345,1.218241,\"Test \"\"place\"\" 3\",Test source,not stated by source,",
  "2000-07,26.701209176452295,2.269314,\"Test \"\"place\"\" 3\",Test source,not stated by source,",
  "2001-07,24.36205607186403,-0.069839,\"Test \"\"place\"\" 3\",Test source,not stated by source,",
  "2002-07,23.43440127314807,-0.997494,\"Test \"\"place\"\" 3\",Test source,not stated by source,",
  "2003-07,23.51525764799295,-0.916637,\"Test \"\"place\"\" 3\",Test source,not stated by source,",
  "2004-07,24.754033248247747,0.322138,\"Test \"\"place\"\" 3\",Test source,not stated by source,",
  "2005-07,24.45493107709451,0.023036,\"Test \"\"place\"\" 3\",Test source,not stated by source,",
  "2006-07,22.91864973225289,-1.513245,\"Test \"\"place\"\" 3\",Test source,not stated by source,",
  "2007-07,22.604171528470395,-1.827723,\"Test \"\"place\"\" 3\",Test source,not stated by source,",
  "2008-07,21.523423624303874,-2.908471,\"Test \"\"place\"\" 3\",Test source,not stated by source,",
  "2009-07,22.914711179779736,-1.517184,\"Test \"\"place\"\" 3\",Test source,not stated by source,",
  "2010-07,26.51156213922225,2.079667,\"Test \"\"place\"\" 3\",Test source,not stated by source,",
  "2011-07,25.01879724235588,0.586902,\"Test \"\"place\"\" 3\",Test source,not stated by source,",
  "2012-07,22.691142974127132,-1.740752,\"Test \"\"place\"\" 3\",Test source,not stated by source,",
  "2013-07,23.349628578267435,-1.082266,\"Test \"\"place\"\" 3\",Test source,not stated by source,",
  "2014-07,24.482962537231067,0.051068,\"Test \"\"place\"\" 3\",Test source,not stated by source,"
), check.names = FALSE)
result_3 <- compare(table_3, list(
  list(column = "Surface Air Temperature (2-Meter) (°C)", position = 2, method = "monthly", per_decade = -0.86112, low = -1.65391, high = -0.06833, p = 0.0953)
))
print(result_3)

# ---- 4. Extremes, Test ----
# One
# Data: S; version not stated
table_4 <- read.csv(text = c(
  "Year,TXx (°C),Place,Data_Source,Data_Version,Downloaded_On",
  "1981,-4.493151799868433,Test,S,not stated by source,",
  "1982,1.4269552484607977,Test,S,not stated by source,",
  "1983,1.4929682061923042,Test,S,not stated by source,",
  "1984,-0.30357036403460136,Test,S,not stated by source,",
  "1985,0.06252261622643152,Test,S,not stated by source,",
  "1986,1.1393854963065355,Test,S,not stated by source,",
  "1987,1.149559236041143,Test,S,not stated by source,",
  "1988,,Test,S,not stated by source,",
  "1989,1.5293945685331143,Test,S,not stated by source,",
  "1990,1.1243019707541366,Test,S,not stated by source,",
  "1991,0.1779373209168082,Test,S,not stated by source,",
  "1992,0.313640449128938,Test,S,not stated by source,",
  "1993,0.1061600136684201,Test,S,not stated by source,",
  "1994,1.4676193541255729,Test,S,not stated by source,",
  "1995,-0.6368647811562969,Test,S,not stated by source,",
  "1996,0.7552729394103832,Test,S,not stated by source,",
  "1997,1.37868753804281,Test,S,not stated by source,",
  "1998,1.4136728310076607,Test,S,not stated by source,",
  "1999,0.4096137992005703,Test,S,not stated by source,",
  "2000,1.6813255277171897,Test,S,not stated by source,",
  "2001,0.33770894180298533,Test,S,not stated by source,",
  "2002,0.7697617752104533,Test,S,not stated by source,",
  "2003,1.1395649961882461,Test,S,not stated by source,",
  "2004,0.4365973468751733,Test,S,not stated by source,",
  "2005,-0.3790939909745217,Test,S,not stated by source,",
  "2006,0.6900828940941829,Test,S,not stated by source,",
  "2007,2.755965212157282,Test,S,not stated by source,",
  "2008,1.0666226940408372,Test,S,not stated by source,",
  "2009,0.19223359849280364,Test,S,not stated by source,",
  "2010,0.5895552019341412,Test,S,not stated by source,",
  "2011,0.9461980255500184,Test,S,not stated by source,",
  "2012,1.903752759964857,Test,S,not stated by source,",
  "2013,0.5780077173347153,Test,S,not stated by source,",
  "2014,1.3176070180700221,Test,S,not stated by source,",
  "2015,-0.5051071888626362,Test,S,not stated by source,",
  "2016,0.8589989507925816,Test,S,not stated by source,",
  "2017,-2.255767647036979,Test,S,not stated by source,",
  "2018,-0.07211883299771027,Test,S,not stated by source,",
  "2019,2.4329626489223974,Test,S,not stated by source,",
  "2020,1.3953087271502043,Test,S,not stated by source,"
), check.names = FALSE)
result_4 <- compare(table_4, list(
  list(column = "TXx (°C)", position = 2, method = "yearly", per_decade = 0.05404624261098838, low = -0.24350093009923443, high = 0.3481049978845546, p = 0.8101645916335244)
))
print(result_4)

# ---- 5. Extremes, Test ----
# One
# Data: S; version not stated
table_5 <- read.csv(text = c(
  "Year,TXx (°C),Place,Data_Source,Data_Version,Downloaded_On",
  "1981,-2.469005184676471,Test,S,not stated by source,",
  "1982,-0.160178383497193,Test,S,not stated by source,",
  "1983,0.8093491935699619,Test,S,not stated by source,",
  "1984,-1.249851578650179,Test,S,not stated by source,",
  "1985,-0.5091996394669113,Test,S,not stated by source,",
  "1986,-0.19011617235900738,Test,S,not stated by source,",
  "1987,1.0799617975919764,Test,S,not stated by source,",
  "1988,-0.7571392236658475,Test,S,not stated by source,",
  "1989,1.6358899106901579,Test,S,not stated by source,",
  "1990,0.059974218491949144,Test,S,not stated by source,",
  "1991,-1.7197933669281624,Test,S,not stated by source,",
  "1992,0.1358285551687642,Test,S,not stated by source,",
  "1993,-0.7752620247030063,Test,S,not stated by source,",
  "1994,0.2369181437950722,Test,S,not stated by source,",
  "1995,-1.8259905875562672,Test,S,not stated by source,"
), check.names = FALSE)
result_5 <- compare(table_5, list(
  list(column = "TXx (°C)", position = 2, method = "yearly", per_decade = 0.2960069386659572, low = -1.840773576451096, high = 2.199216989909993, p = 0.9226685565645805)
))
print(result_5)

# ---- 6. Extremes, Test ----
# One
# Data: S; version not stated
table_6 <- read.csv(text = c(
  "Year,TXx (°C),Place,Data_Source,Data_Version,Downloaded_On",
  "1981,2,Test,S,not stated by source,",
  "1982,0,Test,S,not stated by source,",
  "1983,-1,Test,S,not stated by source,",
  "1984,3,Test,S,not stated by source,",
  "1985,-3,Test,S,not stated by source,",
  "1986,3,Test,S,not stated by source,",
  "1987,1,Test,S,not stated by source,",
  "1988,,Test,S,not stated by source,",
  "1989,2,Test,S,not stated by source,",
  "1990,6,Test,S,not stated by source,",
  "1991,-2,Test,S,not stated by source,",
  "1992,3,Test,S,not stated by source,",
  "1993,-1,Test,S,not stated by source,",
  "1994,4,Test,S,not stated by source,",
  "1995,3,Test,S,not stated by source,",
  "1996,2,Test,S,not stated by source,",
  "1997,-1,Test,S,not stated by source,",
  "1998,1,Test,S,not stated by source,",
  "1999,4,Test,S,not stated by source,",
  "2000,1,Test,S,not stated by source,",
  "2001,2,Test,S,not stated by source,",
  "2002,4,Test,S,not stated by source,",
  "2003,-1,Test,S,not stated by source,",
  "2004,1,Test,S,not stated by source,",
  "2005,2,Test,S,not stated by source,",
  "2006,1,Test,S,not stated by source,",
  "2007,4,Test,S,not stated by source,",
  "2008,1,Test,S,not stated by source,",
  "2009,7,Test,S,not stated by source,",
  "2010,2,Test,S,not stated by source,",
  "2011,1,Test,S,not stated by source,",
  "2012,6,Test,S,not stated by source,",
  "2013,7,Test,S,not stated by source,",
  "2014,4,Test,S,not stated by source,",
  "2015,1,Test,S,not stated by source,"
), check.names = FALSE)
result_6 <- compare(table_6, list(
  list(column = "TXx (°C)", position = 2, method = "yearly", per_decade = 0.6666666666666666, low = 0, high = 1.6666666666666665, p = 0.10477970660717062)
))
print(result_6)

# References
# Hirsch & Slack (1984), Water Resources Research 20, 727-732 (seasonal Kendall test).
# Santer et al. (2008), Int. J. Climatology 28, 1703-1722 (trend uncertainty with persistence).
# Data: Test source.
# R
