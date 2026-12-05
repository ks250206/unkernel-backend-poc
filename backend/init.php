<?php

require __DIR__.'/vendor/autoload.php';

if (!is_dir('/run/kodama/cache')) {
    fwrite(STDERR, "永続ディスクをマウントできませんでした。\n");
    exit(1);
}
(new App\Timeline)->boot();
