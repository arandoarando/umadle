Umadle
======

The source code of `umadle.me <https://umadle.me>`_: a daily 3D uma roll (a character, an outfit, a dance and a
song, scored by rarity), a free mode for staging your own scenes, Umadle Studio (a timeline editor for making videos
with them), and the tools that build the site's content.

**This repository is published for forking only.** Issues and pull requests are closed, and nothing here is supported.
Take it, change it, run your own.

    **Unofficial fan project.** Umadle isn't affiliated with or endorsed by Cygames or any other rights holder.
    **No game assets are included**: no models, animations, stages, music, art or recordings. Characters and other
    names are used only to identify them. You need your own legally obtained copies of anything you load into it.

What's here
-----------

.. list-table::
   :header-rows: 1
   :widths: 30 70

   * - Path
     - What it is
   * - ``site/``
     - The website: plain HTML, CSS and JavaScript (three.js), with a little PHP for sign-in, sharing, the daily board
       and suggestions. No framework and no bundler.
   * - ``site/studio/``
     - Umadle Studio.
   * - ``build.mjs``
     - Rebuilds ``site/manifest.json`` from what's in ``site/music``, ``site/art`` and ``umas/``, and stamps ``?v=``
       cache hashes.
   * - ``serve.py``, ``Uma3d.bat``
     - A local dev server on http://localhost:8767.
   * - ``tools/``
     - Python and Node scripts that turn game files into the GLBs the site loads (``mini.py``, ``tall.py``,
       ``*_to_glb.py``), and that score, sync and check them.
   * - ``app/``
     - A Tauri 2 desktop shell for free mode with your own music.
   * - ``deploy.sh``, ``deploy-ionos.sh``
     - Atomic deploys over SSH (``tools/release.sh`` runs on the server). Set ``TEST_SSH`` and ``PROD_SSH`` to your SSH
       options and host, e.g. ``PROD_SSH="-i ~/.ssh/key user@host"``.

Running it
----------

.. code:: sh

   python serve.py 8767   # then open http://localhost:8767

Without content the page loads but has nothing to show. The site expects:

- ``site/models/*.glb`` plus ``site/models/index.json`` (a list of ``"<id> <Name> - <Outfit>"`` names)
- ``site/anims/*.glb`` plus ``site/anims/index.json`` (dance names ending in ``_loop``)
- ``site/music/*`` audio files, then ``node build.mjs`` to write ``site/manifest.json``
- optionally ``site/stages/``, ``site/tall/``, ``site/props/`` and the generated score tables (``python tools/score.py``)

The scripts in ``tools/`` show how each of these is made. Most expect other open-source tools to be installed alongside
them (see `THIRD_PARTY.rst <THIRD_PARTY.rst>`_), and local paths at the top of the scripts will need changing.

Studio is at ``/studio/``. Making a move from a video also needs ``site/capture/``, which isn't included:
`THIRD_PARTY.rst <THIRD_PARTY.rst>`__ lists the models and runtime it uses.

Server features (PHP)
---------------------

Discord sign-in, history sync, friends, the daily board, share embeds and the suggestions box run on PHP 8 with SQLite
(``pdo_sqlite``) and curl. Everything they store lives outside the web root, in folders next to it, so a deploy never
touches it:

- ``../accounts/discord.json``: the ``client_id`` and ``client_secret`` of your own Discord application. Without it,
  sign-in stays off.
- Salts, keys and PINs (``../accounts/salt``, the suggestions secret and admin key, and ``../stats/key`` and ``pin``)
  are made on first use or put there by hand. See the comment at the top of each PHP file.

Never put any of these inside ``site/``.

License
-------

MIT for the code (see `LICENSE <LICENSE>`_). Bundled third-party code and fonts keep their own licenses (see
`THIRD_PARTY.rst <THIRD_PARTY.rst>`__). The license gives no rights to any game or other third-party content.
