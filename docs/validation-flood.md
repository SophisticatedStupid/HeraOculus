# Flood mapping: skill on real floods

Written by `scripts/validate_flood.py`. Do not edit by hand.

The water step of the flood map, scored against water drawn by hand in Sen1Floods11 (Bonafilia et al. 2020), Sentinel-1 scenes of 512 x 512 pixels from flood events in many countries. The water boundaries were chosen on the validation split; the test split was only scored.

| Split | Scenes | Polarization | Boundary | Overlap (IoU) | Mapped water that is water | Real water that is found | Correct pixels |
|---|---|---|---|---|---|---|---|
| validation | 89 | VH | -23 dB | 0.52 | 80% | 60% | 94% |
| validation | 89 | VH | -22 dB (used) | 0.53 | 74% | 65% | 94% |
| validation | 89 | VH | -21 dB | 0.52 | 66% | 71% | 93% |
| validation | 89 | VV | -16 dB | 0.47 | 84% | 51% | 94% |
| validation | 89 | VV | -15 dB (used) | 0.47 | 75% | 56% | 93% |
| validation | 89 | VV | -14 dB | 0.46 | 64% | 61% | 92% |
| **test** | 90 | VH | -23 dB | 0.58 | 83% | 65% | 94% |
| **test** | 90 | VH | -22 dB (used) | 0.58 | 78% | 70% | 94% |
| **test** | 90 | VH | -21 dB | 0.57 | 71% | 74% | 93% |
| **test** | 90 | VV | -16 dB | 0.47 | 83% | 52% | 93% |
| **test** | 90 | VV | -15 dB (used) | 0.47 | 76% | 56% | 92% |
| **test** | 90 | VV | -14 dB | 0.46 | 66% | 60% | 91% |

What this means: a map from one fixed boundary finds the open, calm water and misses much of the rest, mainly water under plants, in streets and roughened by wind, so the mapped area is usually too small. The score covers water of any kind. The comparison with a scene from before the flood, which separates new flood from permanent water, was tested only on simulated scenes (`backend/tests/test_flood.py`), because the data set has no such pairs.
