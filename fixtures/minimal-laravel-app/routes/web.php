<?php

use App\Http\Controllers\PostController;
use Illuminate\Support\Facades\Route;

Route::get('/', function () {
    return view('welcome', ['title' => 'Fixture App', 'body' => 'Hello!']);
});

Route::get('/posts/{id}', [PostController::class, 'show'])
    ->name('posts.show');

Route::get('/about', function () {
    return config('app.name') . ' - ' . __('messages.welcome');
});
