# Synthetic tracking benchmark

`python3 gen.py` renders 20 H.264 test videos (+ ground-truth JSON) into `videos/`:
brushed metal / wood+orange fruit / white / dark wheels, motion blur, camera shake & drift, flicker, hand occlusion,
reversal, two markers, low light + heavy compression.
`node --import tsx eval.ts [prefix]` reports valid-frame count, angular error vs truth and the fitted α for each tracker.
