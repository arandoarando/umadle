Third-party code and fonts
==========================

Included here
-------------

.. list-table::
   :header-rows: 1

   * - Path
     - Project
     - License
   * - ``site/vendor/three/``
     - `three.js <https://github.com/mrdoob/three.js>`_ and its loaders
     - MIT
   * - ``site/vendor/three/fflate.module.js``
     - `fflate <https://github.com/101arrowz/fflate>`_
     - MIT
   * - ``site/vendor/mediabunny*.mjs``
     - `Mediabunny <https://github.com/Vanilagy/mediabunny>`_, with small changes
     - MPL-2.0
   * - ``site/vendor/h264-mp4-encoder.web.js``
     - `h264-mp4-encoder <https://github.com/TrevorSundberg/h264-mp4-encoder>`_
     - see ``h264-mp4-encoder.LICENSE.txt``
   * - ``site/fonts/display.woff2``
     - `Fredoka <https://github.com/google/fonts>`_ (subset)
     - SIL OFL 1.1
   * - ``site/fonts/overlay-jp.woff2``
     - `Noto Sans JP <https://github.com/google/fonts>`__ (subset)
     - SIL OFL 1.1
   * - ``site/fonts/overlay-emoji.woff2``
     - `Noto Color Emoji <https://github.com/googlefonts/noto-emoji>`_ (subset)
     - SIL OFL 1.1

Used by Studio, not included
----------------------------

Making a move from a video loads these from ``site/capture/``:

.. list-table::
   :header-rows: 1

   * - File
     - Project
     - License
   * - ``body.onnx``, ``fit.onnx``
     - `InstantHMR <https://github.com/Naturalpad-studio/InstantHMR>`_, split in two
     - SAM License, weights for non-commercial use only
   * - ``people.onnx``
     - `YOLOX-Tiny <https://github.com/Megvii-BaseDetection/YOLOX>`_
     - Apache-2.0
   * - ``rig.json``
     - Joints of the `Momentum Human Rig <https://github.com/facebookresearch/MHR>`_
     - Apache-2.0
   * - ``ort/``
     - `ONNX Runtime Web <https://github.com/microsoft/onnxruntime>`_
     - MIT

The converters in ``tools/`` call out to other open-source projects (UmaViewer, SA Tools, SoulsFormats, CUE4Parse and
others). Those aren't included either: get them from their own repos.
