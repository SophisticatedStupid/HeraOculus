"""Automatic model building: split, compare ready-made models, test once, report.

Order of work, and why it does not leak:
1. The test rows are set aside first: the latest dates, whole areas, whole
   groups, or (only when rows are independent) a random fifth.
2. Models are compared by cross-validation inside the training rows, with folds
   built the same way. All preprocessing is fitted inside each fold.
3. Only the winner is scored on the test rows, once, next to a simple guess.
"""

from __future__ import annotations

import warnings
from typing import Any, Callable, Optional

import numpy as np
import pandas as pd
from scipy import stats
from sklearn.compose import ColumnTransformer
from sklearn.ensemble import (
    HistGradientBoostingClassifier,
    HistGradientBoostingRegressor,
    RandomForestClassifier,
    RandomForestRegressor,
)
from sklearn.impute import SimpleImputer
from sklearn.linear_model import LogisticRegression, RidgeCV
from sklearn.model_selection import (
    GroupKFold,
    KFold,
    StratifiedGroupKFold,
    StratifiedKFold,
    TimeSeriesSplit,
)
from sklearn.pipeline import Pipeline
from sklearn.preprocessing import OneHotEncoder, StandardScaler

SEED = 42
MIN_ROWS = 50
MIN_TEST_ROWS = 10
MIN_PER_CLASS = 10
MAX_CLASSES = 20
MIN_GROUPS = 5
MIN_UNITS_FOR_INTERVAL = 8
N_BOOTSTRAP = 1000
SEASON = ["season (sin)", "season (cos)"]
SEASON_LABEL = "time of year"

SPLIT_TEXT = {
    "time": "Trained on the earlier dates and tested on the latest {n} dates, from {start}.",
    "spatial": "Tested on {n} whole map areas (about {size:.2g}° wide) that the model never saw.",
    "group": 'Tested on {n} whole groups of "{column}" that the model never saw.',
    "random": "Tested on a random fifth of the rows. This is only fair when rows are independent of each other.",
}


# ---------------------------------------------------------------- models


def _preprocess(numeric: list[str], categorical: list[str]) -> ColumnTransformer:
    return ColumnTransformer(
        [
            ("num", Pipeline([("fill", SimpleImputer(strategy="median", keep_empty_features=True)), ("scale", StandardScaler())]), numeric),
            (
                "cat",
                OneHotEncoder(handle_unknown="infrequent_if_exist", max_categories=20, sparse_output=False),
                categorical,
            ),
        ]
    )


def _models(task: str, n_rows: int) -> dict[str, Any]:
    sample = 3000 if n_rows > 3000 else None  # rows per tree; keeps large tables quick
    if task == "classification":
        return {
            "Logistic regression": LogisticRegression(max_iter=2000),
            "Random forest": RandomForestClassifier(200, min_samples_leaf=3, max_samples=sample, random_state=SEED, n_jobs=1),
            "Gradient boosting": HistGradientBoostingClassifier(
                max_iter=150, learning_rate=0.06, max_leaf_nodes=15, early_stopping=False, random_state=SEED
            ),
        }
    return {
        "Linear regression (ridge)": RidgeCV(alphas=np.logspace(-3, 4, 15)),
        "Random forest": RandomForestRegressor(200, min_samples_leaf=3, max_features=0.5, max_samples=sample, random_state=SEED, n_jobs=1),
        "Gradient boosting": HistGradientBoostingRegressor(
            max_iter=150, learning_rate=0.06, max_leaf_nodes=15, early_stopping=False, random_state=SEED
        ),
    }


class _SimpleGuess:
    """What anyone could predict without a model: the usual value, or the usual value for the month."""

    def __init__(self, classes: Optional[np.ndarray], by_month: bool):
        self.classes, self.by_month = classes, by_month

    def _summary(self, y: np.ndarray) -> Any:
        if self.classes is None:
            return float(np.mean(y))
        return np.array([np.mean(y == c) for c in self.classes])

    def fit(self, y: np.ndarray, month: Optional[np.ndarray]) -> "_SimpleGuess":
        self.overall = self._summary(y)
        self.monthly = {}
        if self.by_month and month is not None:
            self.monthly = {m: self._summary(y[month == m]) for m in np.unique(month)}
        return self

    def predict(self, month: Optional[np.ndarray], n: int) -> np.ndarray:
        if not self.monthly or month is None:
            return np.array([self.overall] * n)
        return np.array([self.monthly.get(m, self.overall) for m in month])


# ---------------------------------------------------------------- input


def _as_column(values: list[Any]) -> pd.Series:
    """Numbers stay numbers; anything with text becomes a category, with None for a missing cell."""
    present = [v for v in values if v is not None and v != ""]
    if all(isinstance(v, (int, float)) for v in present):
        return pd.Series([np.nan if v is None or v == "" else float(v) for v in values], dtype=float)
    return pd.Series([None if v is None or v == "" else str(v) for v in values], dtype=object)


def _parse_dates(dates: list[Optional[str]]) -> pd.Series:
    try:
        parsed = pd.to_datetime(pd.Series(dates, dtype=object), format="ISO8601", errors="raise", utc=True)
    except (ValueError, TypeError) as exc:
        raise ValueError("Dates must be written YYYY, YYYY-MM or YYYY-MM-DD.") from exc
    if parsed.isna().any():
        raise ValueError("Every row needs a date when dates are used.")
    return parsed.dt.tz_localize(None).dt.normalize()


def _detect_task(target: pd.Series) -> str:
    present = target.dropna()
    if present.dtype == object or present.nunique() <= 2:
        return "classification"
    whole = bool(np.all(present == np.round(present)))
    return "classification" if whole and present.nunique() <= 8 and len(present) / present.nunique() >= 10 else "regression"


def _label(value: Any) -> str:
    """Class names as written: 1.0 in a numeric column was 1 in the file."""
    return str(int(value)) if isinstance(value, float) and value.is_integer() else str(value)


# ---------------------------------------------------------------- splitting


def _map_blocks(lat: np.ndarray, lon: np.ndarray) -> tuple[np.ndarray, float]:
    """Square areas, as large as possible while leaving about 40 of them with data, so that 8 can be tested."""
    extent = max(np.ptp(lat), np.ptp(lon))
    if extent == 0:
        raise ValueError("All rows are at the same place, so they cannot be split by area. Choose another split.")
    for per_side in range(4, 41):
        size = extent / per_side
        blocks = np.floor((lat - lat.min()) / size) * 1000 + np.floor((lon - lon.min()) / size)
        if len(np.unique(blocks)) >= 40:
            break
    return blocks, float(size)


def _folds(kind: str, y: np.ndarray, units: np.ndarray, task: str, n_splits: int) -> list[tuple[np.ndarray, np.ndarray]]:
    """Cross-validation folds that keep dates in order and never divide an area or a group."""
    empty = np.zeros(len(y))
    if kind == "time":
        unique = np.unique(units)
        return [
            (np.flatnonzero(np.isin(units, unique[tr])), np.flatnonzero(np.isin(units, unique[te])))
            for tr, te in TimeSeriesSplit(n_splits).split(unique)
        ]
    if kind == "random":
        splitter = (StratifiedKFold if task == "classification" else KFold)(n_splits, shuffle=True, random_state=SEED)
        return list(splitter.split(empty, y))
    splitter = (StratifiedGroupKFold if task == "classification" else GroupKFold)(n_splits, shuffle=True, random_state=SEED)
    with warnings.catch_warnings():
        warnings.simplefilter("ignore")
        return list(splitter.split(empty, y, groups=units))


def _hold_out(kind: str, y: np.ndarray, units: np.ndarray, task: str) -> tuple[np.ndarray, np.ndarray]:
    if kind == "time":
        unique = np.unique(units)
        first_test = unique[int(np.floor(len(unique) * 0.8))]
        return np.flatnonzero(units < first_test), np.flatnonzero(units >= first_test)
    return _folds(kind, y, units, task, 5)[0]


# ---------------------------------------------------------------- scoring


def _probabilities(model: Any, X: pd.DataFrame, classes: np.ndarray) -> np.ndarray:
    """Class probabilities in a fixed order; a class absent from training gets zero."""
    out = np.zeros((len(X), len(classes)))
    out[:, np.searchsorted(classes, model.classes_)] = model.predict_proba(X)
    return out


def _row_loss(y: np.ndarray, predicted: np.ndarray, classes: Optional[np.ndarray]) -> np.ndarray:
    """Squared error, or the Brier score, which rewards honest probabilities even when classes are uneven."""
    if classes is None:
        return (y - predicted) ** 2
    return ((predicted - (y[:, None] == classes[None, :])) ** 2).sum(axis=1)


def _block_length(series: np.ndarray) -> int:
    """How many neighbouring dates carry about one independent value, from the autocorrelation."""
    n = len(series)
    x = series - series.mean()
    variance = float(x @ x)
    if variance == 0:
        return 1
    total = 1.0
    for lag in range(1, n // 2):
        rho = float(x[lag:] @ x[:-lag]) / variance
        if rho <= 2 / np.sqrt(n):
            break
        total += 2 * rho
    return int(np.ceil(total))


def _by_date(units: np.ndarray, values: np.ndarray) -> np.ndarray:
    _, inverse = np.unique(units, return_inverse=True)
    return np.bincount(inverse, values) / np.bincount(inverse)


def _bootstrap(units: np.ndarray, length: int, statistic: Callable[[np.ndarray], list[float]]) -> tuple[Optional[np.ndarray], int]:
    """Resample runs of `length` dates, or whole areas, groups or rows, whichever are independent."""
    rng = np.random.default_rng(SEED)
    unique, inverse = np.unique(units, return_inverse=True)
    n = len(unique)
    independent = n // length
    if independent < MIN_UNITS_FOR_INTERVAL:
        return None, independent
    rows = [np.flatnonzero(inverse == i) for i in range(n)] if len(units) != n else np.argsort(units, kind="stable")[:, None]
    draws = []
    for _ in range(N_BOOTSTRAP):
        starts = rng.integers(0, n, int(np.ceil(n / length)))
        picked = ((starts[:, None] + np.arange(length)) % n).ravel()[:n]
        draws.append(statistic(np.concatenate([rows[i] for i in picked])))
    return np.array(draws), independent


def _interval(draws: Optional[np.ndarray], column: int) -> Optional[list[float]]:
    if draws is None:
        return None
    values = draws[:, column]
    values = values[np.isfinite(values)]
    return [float(v) for v in np.percentile(values, [2.5, 97.5])] if len(values) else None


# ---------------------------------------------------------------- warnings


def _copies_of_target(X: pd.DataFrame, y: np.ndarray, numeric: list[str], categorical: list[str], task: str) -> list[str]:
    """Predictors that give the answer away by themselves, found in the training rows."""
    found = []
    for name in numeric:
        values = X[name].to_numpy(float)
        ok = np.isfinite(values)
        if ok.sum() < 20 or np.ptp(values[ok]) == 0:
            continue
        if task == "regression":
            if abs(stats.spearmanr(values[ok], y[ok]).statistic) > 0.995:
                found.append(name)
        else:
            order = np.argsort(values[ok], kind="stable")
            v, c = values[ok][order], y[ok][order]
            # A perfect separator has every class in one unbroken range of values.
            changes = np.flatnonzero(c[1:] != c[:-1])
            if len(changes) == len(np.unique(c)) - 1 and np.all(v[changes] < v[changes + 1]):
                found.append(name)
    if task == "classification":
        for name in categorical:
            known = X[name].notna().to_numpy()
            table = pd.crosstab(X[name][known].to_numpy(), y[known])
            if len(table) and (table.to_numpy() > 0).sum(axis=1).max() == 1 and len(table) <= known.sum() / 3:
                found.append(name)
    return found


# ---------------------------------------------------------------- main


def run_auto_ml(
    columns: dict[str, list[Any]],
    target: str,
    features: Optional[list[str]] = None,
    *,
    dates: Optional[list[Optional[str]]] = None,
    latitude: Optional[str] = None,
    longitude: Optional[str] = None,
    group: Optional[str] = None,
    task: str = "auto",
    split: str = "auto",
    use_season: bool = True,
) -> dict:
    if target not in columns:
        raise ValueError(f'The target column "{target}" is not in the data.')
    lengths = {len(v) for v in columns.values()} | ({len(dates)} if dates else set())
    if len(lengths) != 1:
        raise ValueError("All columns must have the same number of rows.")
    for name in [*(features or []), *(n for n in (latitude, longitude, group) if n)]:
        if name not in columns:
            raise ValueError(f'The column "{name}" is not in the data.')

    notes: list[str] = []
    cautions: list[str] = []
    n_all = lengths.pop()
    target_all = _as_column(columns[target])
    labelled = target_all.notna().to_numpy()
    if labelled.sum() < MIN_ROWS:
        raise ValueError(f'At least {MIN_ROWS} rows with a value for "{target}" are needed; found {int(labelled.sum())}.')
    if task == "auto":
        task = _detect_task(target_all)
    if task == "regression" and target_all.dtype == object:
        raise ValueError(f'"{target}" contains text, so a number cannot be predicted. Choose categories instead.')

    # Predictors
    chosen = [f for f in (features if features is not None else columns) if f not in (target, group)]
    data = pd.DataFrame({name: _as_column(columns[name]) for name in chosen}, index=range(n_all))
    numeric, categorical = [], []
    for name in chosen:
        column = data[name][labelled].dropna()
        if column.nunique() < 2:
            notes.append(f'"{name}" was left out because it has fewer than two different values.')
        elif column.dtype == object and column.nunique() > max(20, len(column) / 3):
            notes.append(f'"{name}" was left out because almost every row has its own text, like a name or an ID.')
        else:
            (categorical if column.dtype == object else numeric).append(name)

    month = None
    when = _parse_dates(dates) if dates else None
    if when is not None and when.dt.month.nunique() > 1:
        month = when.dt.month.to_numpy()
        if use_season:
            angle = 2 * np.pi * (when.dt.day_of_year.to_numpy() - 1) / 365.25
            data[SEASON[0]], data[SEASON[1]] = np.sin(angle), np.cos(angle)
            numeric += SEASON
    if not numeric and not categorical:
        raise ValueError("No usable predictor columns are left. Choose at least one column that varies.")
    used = numeric + categorical
    data = data[used]
    for name in categorical:
        data[name] = data[name].where(data[name].notna(), "(missing)").astype(object)

    # Split units: rows sharing one never end up on both sides
    if split == "auto":
        split = "time" if when is not None else "spatial" if latitude and longitude else "group" if group else "random"
    block_size = None
    if split == "time":
        if when is None:
            raise ValueError("A split by time needs a date column.")
        units_all = when.to_numpy().astype("datetime64[D]").astype(np.int64)
    elif split == "spatial":
        if not (latitude and longitude):
            raise ValueError("A split by area needs latitude and longitude columns.")
        lat, lon = _as_column(columns[latitude]), _as_column(columns[longitude])
        if lat.dtype == object or lon.dtype == object or lat[labelled].isna().any() or lon[labelled].isna().any():
            raise ValueError("Latitude and longitude must be numbers in every row.")
        units_all = np.full(n_all, -1.0)
        units_all[labelled], block_size = _map_blocks(lat[labelled].to_numpy(), lon[labelled].to_numpy())
    elif split == "group":
        if not group:
            raise ValueError("A split by group needs a group column.")
        units_all = pd.factorize(pd.Series(columns[group], dtype=object).map(lambda v: "" if v is None else str(v)))[0]
    else:
        units_all = np.arange(n_all)

    X = data[labelled].reset_index(drop=True)
    y_raw = target_all[labelled]
    units = units_all[labelled]
    months = month[labelled] if month is not None else None
    classes = None
    if task == "classification":
        y = np.array([_label(v) for v in y_raw])
        classes, counts = np.unique(y, return_counts=True)
        if len(classes) < 2:
            raise ValueError(f'"{target}" has only one category, so there is nothing to predict.')
        if len(classes) > MAX_CLASSES:
            raise ValueError(f'"{target}" has {len(classes)} categories; at most {MAX_CLASSES} are supported. To predict a number, choose numbers instead.')
        if counts.min() < MIN_PER_CLASS:
            raise ValueError(f'Each category needs at least {MIN_PER_CLASS} rows; "{classes[counts.argmin()]}" has {counts.min()}. Merge or remove rare categories.')
    else:
        y = y_raw.to_numpy(float)
        if np.ptp(y) == 0:
            raise ValueError(f'"{target}" never changes, so there is nothing to predict.')

    n_units = len(np.unique(units))
    if split in ("spatial", "group") and n_units < MIN_GROUPS:
        raise ValueError(f"Only {n_units} separate {'areas' if split == 'spatial' else 'groups'} were found; at least {MIN_GROUPS} are needed.")
    if split == "time" and n_units < 30:
        raise ValueError(f"Only {n_units} different dates were found; at least 30 are needed for a split by time.")

    train, test = _hold_out(split, y, units, task)
    if len(test) < MIN_TEST_ROWS:
        raise ValueError(f"Only {len(test)} rows would be left for testing; at least {MIN_TEST_ROWS} are needed.")
    if set(units[train]) & set(units[test]):  # cannot happen; a leak must never pass silently
        raise RuntimeError("Training and test rows overlap.")
    if classes is not None:
        absent = sorted(set(classes) - set(y[train]))
        if absent:
            raise ValueError(f"These categories appear only in the test rows, so they cannot be learned: {', '.join(absent)}.")
        missing_in_test = sorted(set(classes) - set(y[test]))
        if missing_in_test:
            cautions.append(f"No test row has these categories, so the score says nothing about them: {', '.join(missing_in_test)}.")

    # Compare models inside the training rows
    X_train, y_train, units_train = X.iloc[train], y[train], units[train]
    months_train = months[train] if months is not None else None
    n_splits = min(4, len(np.unique(units_train)))
    folds = _folds(split, y_train, units_train, task, n_splits)
    if classes is not None:
        folds = [(tr, te) for tr, te in folds if len(np.unique(y_train[tr])) > 1]
        if not folds:
            raise ValueError("The training rows hold only one category for most of the record. Choose another split or target.")

    def build(name: str, n_rows: int) -> Pipeline:
        return Pipeline([("prepare", _preprocess(numeric, categorical)), ("model", _models(task, n_rows)[name])])

    def predict(model: Pipeline, frame: pd.DataFrame) -> np.ndarray:
        return model.predict(frame) if classes is None else _probabilities(model, frame, classes)

    def score(losses: list[np.ndarray]) -> tuple[float, float]:
        """Error over all folds, and how much it varies between folds."""
        root = np.sqrt if classes is None else (lambda v: v)
        per_fold = [float(root(fold.mean())) for fold in losses]
        return float(root(np.concatenate(losses).mean())), float(np.std(per_fold, ddof=1)) if len(per_fold) > 1 else 0.0

    table = []
    guesses = {"The usual value": False}
    if months is not None:
        guesses["The usual value for the month"] = True
    for label, by_month in guesses.items():
        losses = []
        for tr, te in folds:
            guess = _SimpleGuess(classes, by_month).fit(y_train[tr], months_train[tr] if months_train is not None else None)
            losses.append(_row_loss(y_train[te], guess.predict(months_train[te] if months_train is not None else None, len(te)), classes))
        table.append({"name": label, "kind": "simple guess", "losses": losses})
    with warnings.catch_warnings():
        warnings.simplefilter("ignore")
        for name in _models(task, len(train)):
            losses = []
            for tr, te in folds:
                model = build(name, len(tr)).fit(X_train.iloc[tr], y_train[tr])
                losses.append(_row_loss(y_train[te], predict(model, X_train.iloc[te]), classes))
            table.append({"name": name, "kind": "model", "losses": losses})
        for row in table:
            row["cv_error"], row["cv_spread"] = score(row.pop("losses"))
        best = min((r for r in table if r["kind"] == "model"), key=lambda r: r["cv_error"])
        base = min((r for r in table if r["kind"] == "simple guess"), key=lambda r: r["cv_error"])

        # The one and only look at the test rows
        final = build(best["name"], len(train)).fit(X_train, y_train)
        X_test, y_test, units_test = X.iloc[test], y[test], units[test]
        raw = predict(final, X_test)
    guess = _SimpleGuess(classes, guesses[base["name"]]).fit(y_train, months_train)
    raw_base = guess.predict(months[test] if months is not None else None, len(test))

    # Dates close together are not independent evidence. How slowly the target drifts around the simple
    # guess is measured on the longer training record: a short test period alone would hide it.
    length = 1
    if split == "time":
        expected = guess.predict(months_train, len(train))
        drift = [y_train - expected] if classes is None else [(y_train == c) - expected[:, k] for k, c in enumerate(classes)]
        length = max(_block_length(_by_date(units_train, d)) for d in drift)

    result: dict[str, Any] = {}
    if classes is None:
        se, se_base = _row_loss(y_test, raw, None), _row_loss(y_test, raw_base, None)

        def statistic(i: np.ndarray) -> list[float]:
            rmse, rmse_base = np.sqrt(se[i].mean()), np.sqrt(se_base[i].mean())
            variance = np.var(y_test[i])
            return [rmse, 1 - se[i].mean() / variance if variance > 0 else np.nan, 100 * (1 - rmse / rmse_base) if rmse_base > 0 else np.nan]

        if split == "time":
            length = max(length, _block_length(_by_date(units_test, se_base - se)))
        draws, independent = _bootstrap(units_test, length, statistic)
        rmse, r2, reduction = statistic(np.arange(len(test)))
        predicted: Any = raw
        result["metrics"] = {
            "rmse": rmse, "rmse_ci": _interval(draws, 0),
            "mae": float(np.abs(y_test - raw).mean()),
            "r2": r2, "r2_ci": _interval(draws, 1),
            "baseline_rmse": float(np.sqrt(se_base.mean())),
            "improvement_pct": reduction, "improvement_ci": _interval(draws, 2),
        }
    else:
        predicted = classes[raw.argmax(axis=1)]
        right = (predicted == y_test).astype(float)
        right_base = (classes[raw_base.argmax(axis=1)] == y_test).astype(float)
        # Uneven classes make plain accuracy flattering, so the average over classes is always shown too.
        recall = {c: float(right[y_test == c].mean()) for c in classes if np.any(y_test == c)}

        def statistic(i: np.ndarray) -> list[float]:
            by_class = [right[i][y_test[i] == c].mean() for c in recall if np.any(y_test[i] == c)]
            return [100 * right[i].mean(), 100 * np.mean(by_class), 100 * (right[i].mean() - right_base[i].mean())]

        if split == "time":
            length = max(length, _block_length(_by_date(units_test, right - right_base)))
        draws, independent = _bootstrap(units_test, length, statistic)
        accuracy, balanced, difference = statistic(np.arange(len(test)))
        result["metrics"] = {
            "accuracy_pct": accuracy, "accuracy_ci": _interval(draws, 0),
            "balanced_accuracy_pct": balanced, "balanced_accuracy_ci": _interval(draws, 1),
            "baseline_accuracy_pct": 100 * float(right_base.mean()),
            "improvement_pct": difference, "improvement_ci": _interval(draws, 2),
        }
        result["confusion"] = {
            "labels": classes.tolist(),
            "counts": [[int(np.sum((y_test == a) & (predicted == p))) for p in classes] for a in classes],
        }
        share = np.array([np.mean(y == c) for c in classes])
        if share.max() > 0.7:
            cautions.append(f'{100 * share.max():.0f}% of the rows are "{classes[share.argmax()]}", so high accuracy is easy to get. Look at the balanced accuracy.')

    ci = result["metrics"]["improvement_ci"]
    result["verdict"] = "unclear" if ci is None else "better" if ci[0] > 0 else "worse" if ci[1] < 0 else "no_clear_difference"
    if ci is None:
        cautions.append(f"The test rows hold only about {independent} independent pieces of information, too few for a trustworthy range or verdict.")

    # What the model relies on, measured on the test rows
    with warnings.catch_warnings():
        warnings.simplefilter("ignore")
        importance = _importance(final, X_test, y_test, classes, predict)

    copies = _copies_of_target(X_train, y_train, [c for c in numeric if c not in SEASON], categorical, task)
    if copies:
        cautions.append(
            f"{', '.join(copies)} almost gives the answer away. If it is calculated from the target or measured after it, "
            "the score is not real: remove it and run again."
        )
    if split == "random":
        repeated = X.assign(_y=y).duplicated().mean()
        if repeated > 0.05:
            cautions.append(f"{100 * repeated:.0f}% of the rows are exact repeats, which can put the same row in training and testing and inflate the score.")
    if split != "random":
        plain = [c for c in numeric if c not in SEASON]
        low, high = X_train[plain].min(), X_train[plain].max()
        outside = ((X_test[plain] < low) | (X_test[plain] > high)).any(axis=1).mean() if plain else 0
        if outside > 0.25:
            cautions.append(f"{100 * outside:.0f}% of the test rows have predictor values beyond anything in training, where models are least reliable.")
    if split == "time" and when[labelled].duplicated().any():
        notes.append("Several rows share a date. The test shows how well the model predicts later dates, not new places.")

    # Blank targets are what the user wants filled in: use every labelled row for those.
    new_rows = np.flatnonzero(~labelled)
    filled = []
    if len(new_rows):
        with warnings.catch_warnings():
            warnings.simplefilter("ignore")
            answer = predict(build(best["name"], len(X)).fit(X, y), data.iloc[new_rows])
        for k, row in enumerate(new_rows):
            item = {"row": int(row) + 1, "date": dates[row] if dates else None}
            if classes is None:
                item["predicted"] = float(answer[k])
            else:
                item["predicted"] = str(classes[answer[k].argmax()])
                item["probability"] = float(answer[k].max())
            filled.append(item)

    split_text = {
        "time": lambda: SPLIT_TEXT["time"].format(n=len(np.unique(units_test)), start=str(when[labelled].iloc[test].min().date())),
        "spatial": lambda: SPLIT_TEXT["spatial"].format(n=len(np.unique(units_test)), size=block_size),
        "group": lambda: SPLIT_TEXT["group"].format(n=len(np.unique(units_test)), column=group),
        "random": lambda: SPLIT_TEXT["random"],
    }[split]()
    rows_in_file = np.flatnonzero(labelled)[test]
    return {
        "task": task,
        "target": target,
        "features": [f for f in used if f not in SEASON] + ([SEASON_LABEL] if SEASON[0] in used else []),
        "split": split,
        "split_description": split_text,
        "n_train": len(train),
        "n_test": len(test),
        "error_name": "RMSE" if classes is None else "Brier score",
        "models": sorted(table, key=lambda r: r["cv_error"]),
        "best_model": best["name"],
        "baseline": base["name"],
        **result,
        "importance": importance,
        "test_predictions": [
            {
                "row": int(r) + 1,
                "date": dates[r] if dates else None,
                "actual": float(a) if classes is None else str(a),
                "predicted": float(p) if classes is None else str(p),
            }
            for r, a, p in zip(rows_in_file, y_test, predicted)
        ],
        "new_predictions": filled,
        "cautions": cautions,
        "notes": notes,
        "seed": SEED,
    }


def _importance(model: Pipeline, X: pd.DataFrame, y: np.ndarray, classes: Optional[np.ndarray], predict: Callable) -> list[dict]:
    """Rise in test error when one predictor is shuffled. The two season columns move together."""
    root = np.sqrt if classes is None else (lambda v: v)
    error = lambda frame: float(root(_row_loss(y, predict(model, frame), classes).mean()))  # noqa: E731
    before = error(X)
    rng = np.random.default_rng(SEED)
    names = [[c] for c in X.columns if c not in SEASON] + ([SEASON] if SEASON[0] in X.columns else [])
    out = []
    for group in names:
        rises = []
        for _ in range(5):
            shuffled = X.copy()
            shuffled[group] = X[group].to_numpy()[rng.permutation(len(X))]
            rises.append(error(shuffled) - before)
        out.append({"feature": SEASON_LABEL if group is SEASON else group[0], "error_increase": float(np.mean(rises)), "spread": float(np.std(rises, ddof=1))})
    return sorted(out, key=lambda r: -r["error_increase"])
