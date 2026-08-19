<?php

namespace App\Support;

use App\Models\Post;

class PostRepository extends BaseRepository
{
    public function __construct()
    {
        parent::__construct();
    }

    public function all(): array
    {
        return Post::all();
    }

    public static function make(): static
    {
        return new static();
    }
}
