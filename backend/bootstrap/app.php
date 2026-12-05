<?php

use Illuminate\Foundation\Application;
use Illuminate\Foundation\Configuration\Exceptions;
use Illuminate\Foundation\Configuration\Middleware;
use Illuminate\Http\Request;

require_once __DIR__.'/../vendor/autoload.php';

foreach (['PACKAGES', 'SERVICES', 'CONFIG', 'ROUTES', 'EVENTS'] as $name) {
    putenv("APP_{$name}_CACHE=/run/kodama/cache/".strtolower($name).'.php');
}
putenv('LOG_CHANNEL=errorlog');

$app = Application::configure(basePath: dirname(__DIR__))
    ->withRouting(using: fn () => require __DIR__.'/../routes/api.php')
    ->withMiddleware(fn (Middleware $middleware) => $middleware->use([]))
    ->withExceptions(function (Exceptions $exceptions) {
        $exceptions->shouldRenderJsonWhen(fn (Request $request) => true);
    })->create();
$app->useStoragePath('/run/kodama');

return $app;
